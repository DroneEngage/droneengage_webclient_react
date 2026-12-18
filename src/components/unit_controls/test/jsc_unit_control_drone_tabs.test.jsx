/**
 * WC-0093 — the unit tabs must have unique React keys.
 *
 * The GPIO tab and the Audio tab shared one key, so an Andruav phone
 * unit (GPIO + Audio) showed the GPIO tab many times after re-renders.
 * The Audio pane and the DEBUG pane shared one key too.
 */
import '../../../js/i18n.js';
import { CAndruavUnitObject } from '../../../js/model/js_andruavUnit.js';
import * as js_siteConfig from '../../../js/config/js_siteConfig.js';
import { ClssAndruavUnitDrone } from '../jsc_unit_control_drone.jsx';

function makeUnit(p_isDE) {
    const u = new CAndruavUnitObject();
    u.init();
    u.setPartyID(p_isDE ? 'party-de-tabs' : 'party-andruav-tabs');
    u.m_unitName = 'tabs-test';
    u.fn_setIsDE(p_isDE);
    u.m_modules.has_gpio = true;
    u.m_modules.has_sound = true;
    return u;
}

function tabsFor(p_unit) {
    const ctrl = new ClssAndruavUnitDrone({
        p_unit,
        tab_main: true,
        tab_log: true,
        tab_details: true,
        tab_module: true,
        tab_planning: false,
        tab_collapsed: false,
    });
    return ctrl.createTabs();
}

function keysOf(p_list) {
    return p_list.map((p_el) => p_el.key);
}

function expectUnique(p_keys) {
    expect(new Set(p_keys).size).toBe(p_keys.length);
}

describe('WC-0093 unit tab keys', () => {
    const saved = {};
    const FLAGS = ['DISABLE_GPIO', 'DISABLE_VOICE', 'DISABLE_EXPERIMENTAL'];

    beforeEach(() => {
        for (const f of FLAGS) saved[f] = js_siteConfig.CONST_FEATURE[f];
        js_siteConfig.CONST_FEATURE.DISABLE_GPIO = false;
        js_siteConfig.CONST_FEATURE.DISABLE_VOICE = false;
        js_siteConfig.CONST_FEATURE.DISABLE_EXPERIMENTAL = false;
    });

    afterEach(() => {
        for (const f of FLAGS) js_siteConfig.CONST_FEATURE[f] = saved[f];
    });

    test('an Andruav unit with GPIO and Audio has one GPIO tab and unique keys', () => {
        const unit = makeUnit(false);
        const { container_tabs, container_controls } = tabsFor(unit);
        const pid = unit.getPartyID();
        const tab_keys = keysOf(container_tabs);
        expectUnique(tab_keys);
        expectUnique(keysOf(container_controls));
        expect(tab_keys).toContain(pid + 'li6gpio');
        expect(tab_keys).toContain(pid + 'li6audio');
        const gpio_tabs = container_tabs.filter((p_li) => p_li.props.children.props.title === 'GPIO');
        expect(gpio_tabs).toHaveLength(1);
    });

    test('a DE unit with GPIO, Audio and DEBUG has unique keys', () => {
        const unit = makeUnit(true);
        const { container_tabs, container_controls } = tabsFor(unit);
        const pid = unit.getPartyID();
        expectUnique(keysOf(container_tabs));
        const pane_keys = keysOf(container_controls);
        expectUnique(pane_keys);
        expect(pane_keys).toContain(pid + 'myTabClssCtrlAUDIO');
        expect(pane_keys).toContain(pid + 'myTabClssCtrlEXP');
        expect(pane_keys).toContain(pid + 'myTabClssCtrlGPIO');
    });
});
