import * as js_andruavMessages from '../../messages/js_andruavMessages.js';
import { AndruavClientFacade } from '../js_andruav_facade.js';
import { AndruavClientWS } from '../js_andruav_ws.js';

jest.mock('../js_andruav_ws.js', () => ({
    AndruavClientWS: { _API_sendSYSCMD: jest.fn() },
}));

describe('API_queryMeshTree (WC-0086)', () => {
    beforeEach(() => {
        AndruavClientWS._API_sendSYSCMD.mockClear();
    });

    test('sends Query Server subcommand 2 as a system command', () => {
        AndruavClientFacade.API_queryMeshTree();

        expect(AndruavClientWS._API_sendSYSCMD).toHaveBeenCalledTimes(1);
        expect(AndruavClientWS._API_sendSYSCMD).toHaveBeenCalledWith(
            js_andruavMessages.CONST_TYPE_AndruavSystem_QueryServer,
            { sc: js_andruavMessages.CONST_TYPE_AndruavSystem_QueryServer_SubCmd_Mesh_Tree }
        );
        expect(js_andruavMessages.CONST_TYPE_AndruavSystem_QueryServer_SubCmd_Mesh_Tree).toBe(2);
    });
});
