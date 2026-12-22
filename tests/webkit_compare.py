"""Exercise coordinate comparison in WebKit with nearly coincident offline IFCs."""
from itertools import combinations
from pathlib import Path
from subprocess import PIPE, Popen, check_output
from tempfile import TemporaryDirectory
import json
import os
import re

from playwright.sync_api import expect, sync_playwright


ROOT = Path(__file__).resolve().parents[1]


def fixtures():
    files, expected = [], {}
    for i in range(7):
        name = f'Core-{i+1:02}'
        # Rotate the same block by +/-90 degrees, keeping its projected base
        # centres centimetres apart. Local (10, 22, 3) maps to (-22s, 10s, 3)
        # plus the translation in IfcMapConversion.
        s = 1 if i % 2 == 0 else -1
        east, north, height = 837478.25 + i*.05, 821355.50 - i*.03, 24.75 + i*.05
        conversion = f'{east+22*s:.2f},{north-10*s:.2f},{height-3:.2f},0.,{s}.'
        block = check_output([
            'node', '-e', 'process.stdout.write(require("./tests/block.cjs").step(JSON.parse(process.argv[1])))',
            json.dumps(dict(mapped=True, conversion=conversion))
        ], cwd=ROOT)
        files.append(dict(name=name+'.ifc', mimeType='application/octet-stream', buffer=block))
        expected[name] = (east, north, height, s*90)
    return files, expected


def exercise(page, origin):
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.set_default_timeout(15_000)
    get = page.locator
    entries = get('#coordOverlay .coord-entry[data-id]:visible')
    files, expected = fixtures()
    names = list(expected)

    def refresh():
        page.goto(origin)
        get('#progress').wait_for(state='hidden')
        expect(get('#picker')).to_be_enabled()

    def menu(action):
        if not get('#coordMenu').is_visible():
            get('#coordMenuButton').click()
        get('#coord'+action).click()
        if action != 'Choose' and get('#coordMenu').is_visible():
            page.keyboard.press('Escape')

    def compare(selected):
        expect(entries).to_have_count(len(selected))
        for name in selected:
            entry = get(f'#coordOverlay .coord-entry[data-id="{ids[name]}"]:visible')
            expect(entry).to_contain_text(name)
            east, north, height, angle = expected[name]
            for value in (east, north, height):
                number = re.escape(f'{value:,.3f}').replace(',', ',?')
                expect(entry).to_contain_text(re.compile(r'(?<![\d.])'+number+r'0*(?![\d.])'))
            sign = '[-−]' if angle < 0 else ''
            expect(entry).to_contain_text(re.compile(r'(?<![\d.−-])'+sign+r'90(?:\.0+)?\s*°'))

        # A dense comparison may scroll. Check all boxes in one frame, then
        # verify that even the last entry can actually be brought into view.
        page.evaluate('() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
        boxes = entries.evaluate_all('''els => els.map(el => {
            const {left, right, top, bottom} = el.getBoundingClientRect();
            return {id:el.dataset.id, left, right, top, bottom};
        })''')
        for a, b in combinations(boxes, 2):
            dx = min(a['right'], b['right']) - max(a['left'], b['left'])
            dy = min(a['bottom'], b['bottom']) - max(a['top'], b['top'])
            assert min(dx, dy) <= .5, ('Overlapping coordinate labels', a, b)
        for entry in (entries.last, entries.first):
            entry.scroll_into_view_if_needed()
            expect(entry).to_be_in_viewport(ratio=.5)

    refresh()
    get('#file').set_input_files(files)
    get('#progress').wait_for(state='hidden', timeout=120_000)
    expect(get('#modelLayers [data-model-id]')).to_have_count(len(names))
    response = page.request.get(origin+'/api/models')
    assert response.ok
    ids = {Path(m['name']).stem: m['id'] for m in response.json()}
    assert set(ids) == set(names)

    get('#coordToggle').click()
    expect(get('#coordCard')).to_be_visible()
    expect(entries).to_have_count(0)
    menu('Choose')
    expect(get('#batchList input[data-id]')).to_have_count(len(names))
    expect(get('#batchRemove')).to_have_count(0)
    expect(get('#batchLibrary')).to_have_count(0)
    chosen = names[1:4]
    for name in names:
        get(f'#batchList input[data-id="{ids[name]}"]').set_checked(name in chosen)
    get('#batchCompare').click()
    get('#modal').wait_for(state='hidden')
    compare(chosen)
    entries.first.hover()
    expect(get('#coordLinks .traced .coord-trace')).to_have_attribute('d', re.compile(r'^M.+ L'))
    get('#camera').click()
    get('[data-projection="orthographic"]').click()
    compare(chosen)
    get('#compass').click()
    compare(chosen)
    refresh()
    compare(chosen)
    eye = get(f'#modelLayers [data-model-id="{ids[chosen[0]]}"] .lp-eye')
    eye.click()
    compare(chosen[1:])
    eye.click()
    compare(chosen)

    # The field controls apply independently to the chosen subset.
    get('#coordMenuButton').click()
    get('[data-coord="source"]').click()
    get('[data-coord="grid"]').click()
    expect(entries.locator('.compare-source')).to_have_count(0)
    expect(entries.locator('.compare-grid')).to_have_count(0)
    expect(entries.locator('.compare-angle')).to_have_count(len(chosen))
    get('#coordAll').click()
    compare(chosen)
    menu('Visible')
    compare(names)
    page.set_viewport_size({'width': 390, 'height': 740})
    compare(names)
    expect(get('#coordCompare')).to_have_class(re.compile('dense'))
    entries.first.focus()
    expect(get('#coordLinks .traced .coord-trace')).to_have_attribute('d', re.compile(r'^M.+ L'))
    menu('Active')
    expect(entries).to_have_count(0)
    expect(get('#coordCard')).to_be_visible()
    expect(get('#coordName')).to_contain_text('Core-')
    assert not errors, errors
    print('WebKit passed: model comparison, position, angle, visibility, reload and dense layout')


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
                    exercise(browser.new_page(viewport={'width': 1180, 'height': 880}), url)
                    browser.close()
            finally:
                server.terminate()
