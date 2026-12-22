"""Optional browser regression test. Requires Python Playwright with WebKit."""
from pathlib import Path
from subprocess import Popen, PIPE, check_output
from tempfile import TemporaryDirectory
import os

from playwright.sync_api import sync_playwright


ROOT = Path(__file__).resolve().parents[1]


def exercise(origin):
    fixture = check_output([
        'node', '-e', 'process.stdout.write(require("./tests/block.cjs").step({mapped:true}))'
    ], cwd=ROOT)
    files = [
        dict(name=f'Building-{index}.ifc', mimeType='application/octet-stream',
             buffer=fixture.replace(b'box.ifc', f'building-{index}.ifc'.encode()))
        for index in range(20)
    ]
    with sync_playwright() as playwright:
        browser = playwright.webkit.launch()
        page = browser.new_page(viewport={'width': 690, 'height': 774})
        calls = []
        page.on('response', lambda response: calls.append((response.url.split('?')[0], response.status))
                if response.request.method == 'POST' else None)
        page.goto(origin)
        progress = page.locator('#progress')
        progress.wait_for(state='hidden')

        def upload(batch):
            page.locator('#file').set_input_files(batch)
            progress.wait_for(state='hidden', timeout=120_000)

        # Use a real document and its fetch code. Simulating the browser
        # Origin header from Node would miss WebKit's referrer policy.
        upload(files)
        assert calls == [(origin+'/api/import', 200)]*20 + [(origin+'/api/tiles', 200)], calls
        assert page.locator('[data-model-id]').count() == 20
        records = page.request.get(origin+'/api/models').json()
        assert len(records) == 20
        frag = page.request.get(origin+'/api/models/'+records[0]['id']+'/source.frag').body()
        upload([dict(name='Roundtrip.frag', mimeType='application/octet-stream', buffer=frag),
                dict(name='Empty.ifc', mimeType='application/octet-stream', buffer=b'')])
        assert '1 ready · 1 failed' in page.locator('#noticeMessage').inner_text()
        assert page.locator('[data-model-id]').count() == 21
        page.locator('#noticeDismiss').click()

        # Force a known access error only after verifying real uploads.
        page.route('**/api/import?*', lambda route: route.fulfill(status=403, json={
            'code': 'LOCAL_ACCESS', 'error': 'Access is limited to the local app.'
        }))
        before = len(calls)
        upload(files)
        assert len(calls) == before+1
        assert '1 failed · 19 skipped' in page.locator('#noticeMessage').inner_text()
        assert page.locator('#notice').bounding_box()['height'] < 160
        page.locator('#noticeDetails').click()
        assert page.locator('#importDetails li').count() == 20
        page.locator('#importDetails li').last.scroll_into_view_if_needed()
        page.locator('#dismiss').click()
        page.locator('#noticeDismiss').click()
        assert page.locator('#notice').is_hidden()
        browser.close()
        print('WebKit passed: 20 IFC, offline tiles, Frag, partial success and compact errors')


if __name__ == '__main__':
    with TemporaryDirectory() as folder:
        env = dict(os.environ, DATA_DIR=folder, TILE_DIR=folder+'/empty', NATIVE_CACHE='',
                   OFFLINE_ONLY='1', IN_CONTAINER='0')
        with Popen(['node', '-e', 'require("./server.cjs").start(0).then(s=>console.log(s.address().port))'],
                   cwd=ROOT, env=env, stdout=PIPE, text=True) as server:
            try:
                exercise('http://127.0.0.1:'+str(int(server.stdout.readline())))
            finally:
                server.terminate()
