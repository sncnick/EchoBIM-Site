"""Optional Playwright WebKit test. All writes use a temporary offline library."""
from pathlib import Path
from subprocess import PIPE, Popen, check_output
from tempfile import TemporaryDirectory
from zipfile import ZipFile
import os

from playwright.sync_api import expect, sync_playwright


ROOT = Path(__file__).resolve().parents[1]


def fixtures():
    block = check_output([
        'node', '-e', 'process.stdout.write(require("./tests/block.cjs").step({mapped:true}))'
    ], cwd=ROOT)
    names = ['Wing-01', 'Wing-02', 'Core-01', 'Core-02']
    return [dict(name=name+'.ifc', mimeType='application/octet-stream',
                 buffer=block.replace(b"'Block'", ("'"+name+"'").encode()))
            for name in names]


def exercise(page, origin):
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.set_default_timeout(15_000)
    get = page.locator
    rows = get('#modelLayers [data-model-id]')
    checks = get('#batchList input[data-id]')

    def library():
        response = page.request.get(origin+'/api/models')
        assert response.ok
        return {Path(m['name']).stem: m['id'] for m in response.json()}

    def refresh():
        page.goto(origin)
        get('#progress').wait_for(state='hidden')
        expect(get('#picker')).to_be_enabled()

    def confirm():
        get('#batchRemove').click()
        get('#confirmRemove').click()
        get('#modal').wait_for(state='hidden')
        get('#progress').wait_for(state='hidden')

    refresh()
    assert not library()
    get('#file').set_input_files(fixtures())
    get('#progress').wait_for(state='hidden', timeout=120_000)
    expect(rows).to_have_count(4)
    ids = library()
    assert set(ids) == {'Wing-01', 'Wing-02', 'Core-01', 'Core-02'}

    # Use the section toggles and verify individual preferences survive a reload.
    get('#foldAll').click()
    expect(get('#fold-layers')).to_be_hidden()
    expect(get('#fold-coordinates')).to_be_hidden()
    get('[data-fold="layers"]').click()
    refresh()
    expect(get('#fold-coordinates')).to_be_hidden()
    expect(rows).to_have_count(4)
    expect(get('#fold-layers')).to_be_visible()
    get('#foldAll').click()
    get('#foldAll').click()
    expect(get('#fold-coordinates')).to_be_visible()

    def check(name):
        return get(f'#batchList input[data-id="{ids[name]}"]')

    # Exercise the existing folder controls, including grouping the active layer.
    get('.lp-new').click()
    get('.lp-editor input').fill('Architecture')
    get('.lp-submit').click()
    wing = ['Wing-01', 'Wing-02']
    for name in wing:
        get(f'[data-model-id="{ids[name]}"] .lp-more').click()
        get('.lp-move').select_option(label='Architecture')
    group = get('#modelLayers [data-group-id]').get_attribute('data-group-id')
    get('.lp-folder > .lp-row .lp-more').click()
    get('.lp-manage').click()
    expect(checks).to_have_count(4)
    folder = get(f'#batchList input[data-group="{group}"]')
    expect(folder).to_be_checked()
    expect(checks.and_(get(':checked'))).to_have_count(2)
    for name in wing:
        expect(check(name)).to_be_checked()
    with page.expect_download() as event:
        get('#batchDownload').click()
    download = event.value
    assert download.failure() is None and download.suggested_filename.endswith('.zip')
    with ZipFile(download.path()) as archive:
        assert sorted(archive.namelist()) == [name+'.frag' for name in wing]
        for name in wing:
            cached = page.request.get(f'{origin}/api/models/{ids[name]}/source.frag')
            assert cached.ok and archive.read(name+'.frag') == cached.body()

    # Filter and select all matches. No unrelated layer may be removed.
    folder.uncheck()
    names = get('#batchList .batch-name')
    names.first.click()
    names.nth(2).click(modifiers=['Shift'])
    expect(checks.and_(get(':checked'))).to_have_count(3)
    get('#batchInvert').click()
    expect(checks.and_(get(':checked'))).to_have_count(1)
    get('#batchInvert').press('Control+a')
    expect(checks.and_(get(':checked'))).to_have_count(4)
    get('#batchClear').click()
    get('#batchSearch').fill('wInG-')
    expect(get('#batchList input[data-id]:visible')).to_have_count(2)
    get('#batchAll').check()
    get('#batchSearch').fill('')
    expect(checks.and_(get(':checked'))).to_have_count(2)
    confirm()
    expect(rows).to_have_count(2)
    assert library() == ids
    refresh()
    expect(rows).to_have_count(2)
    for name in ['Core-01', 'Core-02']:
        expect(get(f'#modelLayers [data-model-id="{ids[name]}"]')).to_have_count(1)

    # Clear the scene without deleting files, restore from the library in bulk.
    get('#manageLayers').click()
    get('#batchAll').check()
    confirm()
    refresh()
    expect(get('#emptyScene')).to_be_visible()
    assert library() == ids
    get('#openLibrary').click()
    expect(checks).to_have_count(4)
    get('#batchFilter').select_option('other')
    get('#batchSearch').fill('Core')
    get('#batchAll').check()
    get('#batchAdd').click()
    expect(rows).to_have_count(2)
    get('#progress').wait_for(state='hidden')
    assert library() == ids

    # Delete one open model and one library-only model. Cancel must affect neither.
    get('#manageLayers').click()
    get('#batchLibrary').click()
    expect(checks).to_have_count(4)
    check('Wing-01').check()
    check('Core-01').check()
    get('#batchRemove').click()
    expect(get('#confirmRemove')).to_be_visible()
    get('#modal #cancelRemove:visible, #modal [data-cancel]:visible').first.click()
    assert library() == ids
    expect(rows).to_have_count(2)
    if get('#modal').is_visible():
        get('#dismiss').click()
    get('#picker').click()
    get('#manageLibrary').click()
    expect(checks).to_have_count(4)
    check('Wing-01').check()
    check('Core-01').check()
    confirm()
    assert set(library()) == {'Wing-02', 'Core-02'}
    expect(rows).to_have_count(1)
    expect(get(f'#modelLayers [data-model-id="{ids["Core-02"]}"]')).to_have_count(1)

    # Removing the last file must not restore any deleted layer on startup.
    get('#picker').click()
    get('#manageLibrary').click()
    expect(checks).to_have_count(2)
    get('#batchAll').check()
    confirm()
    assert not library()
    refresh()
    expect(rows).to_have_count(0)
    expect(get('#emptyScene')).to_be_visible()
    assert not library() and not errors, errors
    print('WebKit passed: group ZIP, filtered removal, delete confirmation and reload')


if __name__ == '__main__':
    with TemporaryDirectory() as folder:
        env = dict(os.environ, DATA_DIR=folder, TILE_DIR=folder+'/empty', NATIVE_CACHE='',
                   OFFLINE_ONLY='1', IN_CONTAINER='0')
        with Popen(['node', '-e', 'require("./server.cjs").start(0).then(s=>console.log(s.address().port))'],
                   cwd=ROOT, env=env, stdout=PIPE, text=True) as server:
            try:
                url = 'http://127.0.0.1:'+str(int(server.stdout.readline()))
                with sync_playwright() as playwright:
                    browser = playwright.webkit.launch()
                    exercise(browser.new_page(viewport={'width': 1100, 'height': 810}), url)
                    browser.close()
            finally:
                server.terminate()
