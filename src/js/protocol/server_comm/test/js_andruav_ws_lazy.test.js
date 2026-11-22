/**
 * WC-0066 — AndruavClientWS must not instantiate at module eval.
 *
 * js_andruav_ws, js_main, the facade and the parser import each other
 * in a cycle. Running getInstance() at eval time called fn_init() -
 * which touches js_andruav_parser / js_andruav_facade - while those
 * exports could still sit in TDZ, leaving AndruavClientWS itself in TDZ
 * and killing every later connect with
 * "Cannot access 'AndruavClientWS' before initialization".
 *
 * The export is now a lazy proxy: the first property read builds the
 * instance, when every module in the cycle has finished evaluating.
 */

// Keep the graph light: js_main pulls in the whole app. The parser and
// facade mocks let us observe the constructor's fn_init calls.
jest.mock('../../../app/js_main.js', () => ({
    fn_showSecurityDialog: jest.fn(),
    fn_do_modal_alert: jest.fn(),
}));
jest.mock('../js_andruav_parser.js', () => ({
    AndruavClientParser: { fn_init: jest.fn() },
}));
jest.mock('../js_andruav_facade.js', () => ({
    AndruavClientFacade: { fn_init: jest.fn() },
}));

const { AndruavClientParser } = require('../js_andruav_parser.js');
const { AndruavClientFacade } = require('../js_andruav_facade.js');
const { AndruavClientWS } = require('../js_andruav_ws.js');

describe('AndruavClientWS lazy singleton (WC-0066)', () => {

    test('module eval does not run the constructor side effects', () => {
        // With the old eager export, importing js_andruav_ws ran
        // getInstance() -> constructor -> fn_init -> parser/facade
        // fn_init during evaluation. The mocks must still be untouched.
        expect(AndruavClientParser.fn_init).not.toHaveBeenCalled();
        expect(AndruavClientFacade.fn_init).not.toHaveBeenCalled();
    });

    test('first property read instantiates the singleton', () => {
        expect(AndruavClientWS.socketStatus).not.toBeUndefined();
        expect(AndruavClientParser.fn_init).toHaveBeenCalled();
        expect(AndruavClientFacade.fn_init).toHaveBeenCalled();
    });

    test('property writes reach the instance', () => {
        AndruavClientWS.partyID = 'party-x';
        expect(AndruavClientWS.partyID).toBe('party-x');
        AndruavClientWS.partyID = null;
    });
});
