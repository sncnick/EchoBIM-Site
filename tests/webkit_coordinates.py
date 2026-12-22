"""Coordinate overlay regression test for WebKit, using one temporary offline IFC."""
from pathlib import Path
from subprocess import PIPE, Popen, check_output
from tempfile import TemporaryDirectory
import os
import re

from playwright.sync_api import expect, sync_playwright


ROOT = Path(__file__).resolve().parents[1]


def exercise(page, origin):
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.set_default_timeout(15_000)
    get = page.locator
    overlay = get('#coordOverlay')
    menu = get('#coordMenu')
    labels = {key: overlay.locator('#coord'+key.capitalize()) for key in ('source', 'grid', 'rotation')}

    def refresh():
        page.goto(origin)
        get('#progress').wait_for(state='hidden')
        expect(get('#picker')).to_be_enabled()

    def show(*enabled):
        # The popover may close after each click. Review state on the actual
        # toggle buttons and labels, independent of the menu's current focus.
        for key in sorted(labels, key=lambda k: k not in enabled):
            button = menu.locator(f'[data-coord="{key}"]')
            requested = str(key in enabled).lower()
            if not menu.is_visible():
                get('#coordMenuButton').click()
            if button.get_attribute('aria-pressed') != requested:
                button.click()
            expect(button).to_have_attribute('aria-pressed', requested)
        page.keyboard.press('Escape')
        expect(menu).to_be_hidden()
        for key, label in labels.items():
            if key in enabled:
                expect(label).to_be_visible()
            else:
                expect(label).to_be_hidden()

    def check_values(rotation):
        # The IFC uses mm. Its 90-degree map conversion puts the local point
        # (10, 22, 3) at (837500.25 - 22, 821345.5 + 10, 21.75 + 3) metres.
        for key, patterns in [
            ('source', [r'10(?:\.0+)?', r'22(?:\.0+)?', r'3(?:\.0+)?']),
            ('grid', [r'837,?478\.250*', r'821,?355\.50*', r'24\.750*']),
            ('rotation', [str(rotation)+r'(?:\.0+)?\s*°']),
        ]:
            for value in patterns:
                expect(labels[key]).to_contain_text(re.compile(r'(?<![\d.−-])'+value+r'(?![\d.])'))

    refresh()
    block = check_output([
        'node', '-e', 'process.stdout.write(require("./tests/block.cjs").step({mapped:true}))'
    ], cwd=ROOT)
    get('#file').set_input_files(dict(name='Survey.ifc', mimeType='application/octet-stream', buffer=block))
    get('#progress').wait_for(state='hidden', timeout=120_000)
    expect(get('#modelLayers [data-model-id]')).to_have_count(1)
    expect(overlay).to_be_hidden()
    get('#coordToggle').click()
    expect(overlay).to_be_visible()
    for label in labels.values():
        expect(label).to_be_visible()
    check_values(90)

    show('source')
    show('grid')
    refresh()
    expect(labels['grid']).to_be_visible()
    expect(labels['source']).to_be_hidden()
    expect(labels['rotation']).to_be_hidden()
    show('rotation')
    show('source', 'grid', 'rotation')
    get('#coordToggle').click()
    expect(overlay).to_be_hidden()
    get('#coordToggle').click()
    expect(overlay).to_be_visible()
    check_values(90)

    # Changing the viewing direction must leave the model's grid angle alone.
    get('#compass').click()
    check_values(90)
    get('#edit').click()
    get('#dialogbody input[name="rotation"]').fill('105')
    get('#dialogbody form .primary').click()
    get('#progress').wait_for(state='hidden')
    check_values(105)
    expect(labels['rotation']).to_contain_text(re.compile(r'\+\s*15(?:\.0+)?\s*°'))
    # A supplied Revit reference changes the readout only and is per-model.
    before = labels['grid'].inner_text()
    get('#coordMenuButton').click()
    get('#coordSetup').click()
    for i, value in enumerate(['5.125', '-7.25', '0', '-45']):
        get('#refForm input').nth(i).fill(value)
    get('#refForm .primary').click()
    refresh()
    expect(labels['source']).to_contain_text('Revit reference')
    expect(labels['source']).to_contain_text('5.125')
    expect(labels['rotation']).to_contain_text('-45.00°')
    assert labels['grid'].inner_text() == before
    get('#coordMenuButton').click()
    get('#coordSetup').click()
    get('#refReset').click()
    check_values(105)
    get('#modelLayers .lp-eye').click()
    expect(overlay).to_be_hidden()
    get('#modelLayers .lp-eye').click()
    expect(overlay).to_be_visible()
    refresh()
    expect(overlay).to_be_visible()
    check_values(105)
    expect(labels['rotation']).to_contain_text(re.compile(r'\+\s*15(?:\.0+)?\s*°'))
    assert not errors, errors
    print('WebKit passed: IFC / HK1980, 90° to 105°, label filters, layer visibility and reload')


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
