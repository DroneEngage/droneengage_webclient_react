/* eslint-disable testing-library/no-unnecessary-act */
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import ClssDialogBase from '../dialogs/jsc_dialog_base.jsx';
import { ClssGCSChatDialog } from '../jsc_gcs_chat.jsx';
import { ClssNewsDisplayDialog } from '../jsc_news_display.jsx';
import { ClssNewsWriteDialog } from '../jsc_news_write.jsx';

jest.mock('../../js/hooks/EventBridge.jsx', () => ({
    __esModule: true,
    default: () => null,
    EventBridge: () => null,
}));
jest.mock('../../js/state/session.js', () => ({
    fn_getAndruavUnitList: () => null,
    fn_getAndruavWS: () => null,
}));
jest.mock('../../js/protocol/server_comm/js_andruav_facade.js', () => ({
    AndruavClientFacade: {
        API_sendChatMessage: jest.fn(),
        API_sendNewsPost: jest.fn(),
    },
}));
jest.mock('../../js/protocol/server_comm/js_andruav_ws.js', () => ({
    CONST_TARGETS_GCS: 'GCS',
}));
jest.mock('../../js/protocol/auth/js_andruav_auth.js', () => ({
    js_andruavAuth: {
        fn_do_canChat: () => true,
        fn_do_isViewMode: () => false,
    },
}));
jest.mock('../../js/state/js_localStorage.js', () => ({
    js_localStorage: {
        fn_getChatVisible: () => false,
        fn_setChatVisible: jest.fn(),
        fn_getNewsVisible: () => false,
        fn_setNewsVisible: jest.fn(),
        fn_addNewsSeenIds: jest.fn(),
    },
}));
jest.mock('../../js/app/js_main.js', () => ({
    fn_gotoUnit_byPartyID: jest.fn(),
}));

const m_roots = [];

afterEach(() => {
    act(() => { while (m_roots.length > 0) m_roots.pop().unmount(); });
    document.body.innerHTML = '';
});

function fn_t(key, fallback) {
    return fallback || key;
}

function fn_render(Component, selector) {
    const view = document.createElement('div');
    document.body.appendChild(view);
    const root = createRoot(view);
    const componentRef = React.createRef();
    m_roots.push(root);
    act(() => { root.render(<Component ref={componentRef} t={fn_t} />); });
    return { view, componentRef, panel: view.querySelector(selector) };
}

function fn_chrome(panel) {
    const buttons = panel.querySelector('.card-header').querySelectorAll('button');
    return { close: buttons[0], minimize: buttons[1], opacity: buttons[2] };
}

function fn_expectCloseOpenOpacity(Component, selector, toggleMethod) {
    const { componentRef, panel } = fn_render(Component, selector);
    expect(panel).not.toBeNull();
    expect(panel.style.display).toBe('none');
    expect(panel.style.opacity).toBe('0.4');

    act(() => { componentRef.current[toggleMethod]({ visible: true }); });
    expect(panel.style.display).toBe('block');

    const chrome = fn_chrome(panel);
    act(() => { chrome.opacity.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    expect(panel.style.opacity).toBe('1');
    act(() => { panel.dispatchEvent(new MouseEvent('mouseout', { bubbles: false })); });
    expect(panel.style.opacity).toBe('1');

    act(() => { chrome.close.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    expect(panel.style.display).toBe('none');
    expect(panel.style.opacity).toBe('0.4');
    expect(componentRef.current.state.opaque_clicked).toBe(false);

    act(() => { componentRef.current[toggleMethod]({ visible: true }); });
    expect(panel.style.display).toBe('block');
    expect(panel.style.opacity).toBe('0.4');
    act(() => { panel.dispatchEvent(new MouseEvent('mouseover', { bubbles: false })); });
    expect(panel.style.opacity).toBe('1');
    act(() => { panel.dispatchEvent(new MouseEvent('mouseout', { bubbles: false })); });
    expect(panel.style.opacity).toBe('0.4');
}

describe('chat and news dialog lifecycle', () => {
    test('dialog classes inherit ClssDialogBase directly', () => {
        expect(Object.getPrototypeOf(ClssGCSChatDialog)).toBe(ClssDialogBase);
        expect(Object.getPrototypeOf(ClssNewsDisplayDialog)).toBe(ClssDialogBase);
        expect(Object.getPrototypeOf(ClssNewsWriteDialog)).toBe(ClssDialogBase);
    });

    test('GCS chat keeps standard opacity behavior after close and open', () => {
        fn_expectCloseOpenOpacity(ClssGCSChatDialog, '.gcs-chat-panel', 'fn_onChatToggle');
    });

    test('news display keeps standard opacity behavior after close and open', () => {
        fn_expectCloseOpenOpacity(ClssNewsDisplayDialog, '.news-display-panel', 'fn_onNewsToggle');
    });

    test('news write keeps standard opacity behavior after close and open', () => {
        fn_expectCloseOpenOpacity(ClssNewsWriteDialog, '.news-write-panel', 'fn_onNewsWriteToggle');
    });
});
