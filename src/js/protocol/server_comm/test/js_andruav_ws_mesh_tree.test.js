import { EVENTS as js_event } from '../../../events/js_eventList.js';
import { js_eventEmitter } from '../../../events/js_eventEmitter.js';
import * as js_andruavMessages from '../../messages/js_andruavMessages.js';
import { CONST_FEATURE, fn_applyRuntimeConfig } from '../../../config/js_siteConfig.js';
import { AndruavClientWS } from '../js_andruav_ws.js';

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

class FakeWebSocket {
    constructor(p_url) {
        this.url = p_url;
        this.readyState = FakeWebSocket.CONNECTING;
        this.sent = [];
        FakeWebSocket.last = this;
    }

    send(p_data) {
        this.sent.push(p_data);
    }

    close() {
        this.readyState = FakeWebSocket.CLOSED;
    }
}
FakeWebSocket.CONNECTING = 0;
FakeWebSocket.OPEN = 1;
FakeWebSocket.CLOSED = 3;
FakeWebSocket.last = null;

function fn_stateMessage(p_payload) {
    return JSON.stringify({
        ty: 's',
        mt: js_andruavMessages.CONST_TYPE_AndruavSystem_StateServer,
        sd: '_SYS_',
        ms: p_payload,
    });
}

describe('AndruavClientWS mesh tree state routing (WC-0086/WC-0090)', () => {
    const c_listener = {};
    const c_default_mesh_ui = CONST_FEATURE.DISABLE_SERVER_COMM_MESH_UI;
    let v_mesh_payloads;
    let v_storage_payloads;
    let v_old_websocket;
    let v_original_mesh_ui;

    beforeEach(() => {
        v_original_mesh_ui = CONST_FEATURE.DISABLE_SERVER_COMM_MESH_UI;
        CONST_FEATURE.DISABLE_SERVER_COMM_MESH_UI = false;
        v_mesh_payloads = [];
        v_storage_payloads = [];
        js_eventEmitter.fn_subscribe(js_event.EE_MeshTreeState, c_listener, (p_listener, p_payload) => v_mesh_payloads.push(p_payload));
        js_eventEmitter.fn_subscribe(js_event.EE_StorageServerState, c_listener, (p_listener, p_payload) => v_storage_payloads.push(p_payload));

        v_old_websocket = window.WebSocket;
        window.WebSocket = FakeWebSocket;
        global.WebSocket = FakeWebSocket;

        AndruavClientWS.m_server_ip = '127.0.0.1';
        AndruavClientWS.m_server_port = '19408';
        AndruavClientWS.m_server_port_ss = '19408';
        AndruavClientWS.partyID = 'gcs-mesh-test';
        AndruavClientWS.server_AuthKey = 'key';
        AndruavClientWS.fn_connect('password');
    });

    afterEach(() => {
        CONST_FEATURE.DISABLE_SERVER_COMM_MESH_UI = v_original_mesh_ui;
        js_eventEmitter.fn_unsubscribe(js_event.EE_MeshTreeState, c_listener);
        js_eventEmitter.fn_unsubscribe(js_event.EE_StorageServerState, c_listener);
        AndruavClientWS.fn_destroy();
        window.WebSocket = v_old_websocket;
        global.WebSocket = v_old_websocket;
        FakeWebSocket.last = null;
    });

    test('the flag defaults true and runtime config overrides it', () => {
        expect(c_default_mesh_ui).toBe(true);

        CONST_FEATURE.DISABLE_SERVER_COMM_MESH_UI = true;
        fn_applyRuntimeConfig({ CONST_FEATURE: { DISABLE_SERVER_COMM_MESH_UI: false } });
        expect(CONST_FEATURE.DISABLE_SERVER_COMM_MESH_UI).toBe(false);

        fn_applyRuntimeConfig({ CONST_FEATURE: { DISABLE_SERVER_COMM_MESH_UI: true } });
        expect(CONST_FEATURE.DISABLE_SERVER_COMM_MESH_UI).toBe(true);
    });

    test('subcommand 2 reaches EE_MeshTreeState with the tree payload when the flag is false', () => {
        const c_tree = { server_id: 'RootSrv', level: 0, children: [] };
        FakeWebSocket.last.onmessage({
            data: fn_stateMessage({ sc: 2, v: true, st: 'ok', tree: c_tree }),
        });

        expect(v_mesh_payloads).toHaveLength(1);
        expect(v_mesh_payloads[0].tree).toEqual(c_tree);
        expect(v_storage_payloads).toHaveLength(0);
    });

    test('subcommand 2 is dropped when the flag is true', () => {
        CONST_FEATURE.DISABLE_SERVER_COMM_MESH_UI = true;
        const c_tree = { server_id: 'RootSrv', level: 0, children: [] };
        FakeWebSocket.last.onmessage({
            data: fn_stateMessage({ sc: 2, v: true, st: 'ok', tree: c_tree }),
        });

        expect(v_mesh_payloads).toHaveLength(0);
        expect(v_storage_payloads).toHaveLength(0);
    });

    test('other state-server replies keep the storage-server event', () => {
        FakeWebSocket.last.onmessage({
            data: fn_stateMessage({ sc: 1, v: true, st: 'ok' }),
        });

        expect(v_mesh_payloads).toHaveLength(0);
        expect(v_storage_payloads).toHaveLength(1);
    });
});
