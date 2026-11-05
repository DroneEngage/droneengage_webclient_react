/*jshint esversion: 6 */
/**
 * Model test for AN-0124: addModules() compares the andruav_phone entry
 * (class gen, key 'andruav_phone', v = the APK BuildConfig.VERSION_NAME)
 * with CONST_MODULE_VERSIONS.andruav and sets z/version_info, so the
 * Andruav card shows the APK version and the update sign when it is
 * old. Other gen-class modules keep z = 0.
 */
import { CAndruavUnitObject } from '../js_andruavUnit.js';
import * as js_siteConfig from '../../config/js_siteConfig.js';

const ANDRUAV = { version: '15.0.2', url: 'https://example/apk', help: 'https://example/help' };

const fn_phoneModule = (version) => ({
    c: 'gen', k: 'andruav_phone', v: version, d: false, t: 0,
});

function fn_makeUnit() {
    const unit = new CAndruavUnitObject();
    unit.init();
    unit.setPartyID('party-modules-test');
    return unit;
}

beforeEach(() => {
    js_siteConfig.CONST_MODULE_VERSIONS.andruav = ANDRUAV;
});

afterAll(() => {
    delete js_siteConfig.CONST_MODULE_VERSIONS.andruav;
});

describe('CAndruavUnitObject.addModules andruav_phone version check (AN-0124)', () => {
    test('older APK version: z = -1 and version_info set', () => {
        const unit = fn_makeUnit();
        unit.m_modules.addModules([fn_phoneModule('15.0.1')]);
        const m = unit.m_modules.getModuleByKey('andruav_phone');
        expect(m.z).toBe(-1);
        expect(m.version_info).toBe(ANDRUAV);
    });

    test('equal APK version: z = 0 and version_info set', () => {
        const unit = fn_makeUnit();
        unit.m_modules.addModules([fn_phoneModule('15.0.2')]);
        const m = unit.m_modules.getModuleByKey('andruav_phone');
        expect(m.z).toBe(0);
        expect(m.version_info).toBe(ANDRUAV);
    });

    test('newer APK version: z = 1 and version_info set', () => {
        const unit = fn_makeUnit();
        unit.m_modules.addModules([fn_phoneModule('15.0.3')]);
        const m = unit.m_modules.getModuleByKey('andruav_phone');
        expect(m.z).toBe(1);
        expect(m.version_info).toBe(ANDRUAV);
    });

    test('no andruav entry in CONST_MODULE_VERSIONS: z = 0', () => {
        delete js_siteConfig.CONST_MODULE_VERSIONS.andruav;
        const unit = fn_makeUnit();
        unit.m_modules.addModules([fn_phoneModule('15.0.0')]);
        const m = unit.m_modules.getModuleByKey('andruav_phone');
        expect(m.z).toBe(0);
    });

    test('a non-phone gen module keeps z = 0 and no version_info', () => {
        const unit = fn_makeUnit();
        unit.m_modules.addModules([{ c: 'gen', k: 'other_module', v: '9.9.9', d: false, t: 0 }]);
        const m = unit.m_modules.getModuleByKey('other_module');
        expect(m.z).toBe(0);
        expect(m.version_info).toBeUndefined();
    });
});
