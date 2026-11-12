/*jshint esversion: 6 */
/**
 * WC-0053 / TASK-41 - fn_dispatch guard.
 *
 * js_event.X resolves to undefined for a name missing from
 * js_eventList.js (the old unregistered-name bugs). fn_dispatch must
 * warn in development mode and still reach no subscriber.
 */
import { js_eventEmitter } from '../js_eventEmitter.js';

const C_EVENT = 'EVT_test_unregistered_dispatch';

describe('js_eventEmitter fn_dispatch guard (WC-0053)', () => {
    let warn;
    let listener;
    let cb;

    beforeEach(() => {
        warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
        cb = jest.fn();
        listener = {};
        js_eventEmitter.fn_subscribe(C_EVENT, listener, cb);
    });

    afterEach(() => {
        js_eventEmitter.fn_unsubscribe(C_EVENT, listener);
        warn.mockRestore();
    });

    test('fn_dispatch(undefined) warns and calls no subscriber', () => {
        js_eventEmitter.fn_dispatch(undefined);
        expect(warn).toHaveBeenCalled();
        expect(cb).not.toHaveBeenCalled();
    });

    test('fn_dispatch of a registered event name reaches its subscriber', () => {
        js_eventEmitter.fn_dispatch(C_EVENT, { x: 1 });
        expect(cb).toHaveBeenCalledTimes(1);
        expect(warn).not.toHaveBeenCalled();
    });
});
