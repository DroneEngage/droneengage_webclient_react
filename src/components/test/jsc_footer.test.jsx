/* eslint-disable testing-library/no-unnecessary-act */
/**
 * WC-0060 - footer build stamp.
 *
 * The footer fetches /version.json at mount and shows
 * "build:<build_number> <short_sha>" plus " dirty" when the stamp says
 * the tree was dirty. Without a stamp it falls back to the package.json
 * build_number alone.
 */
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';

import ClsFooterControl from '../jsc_footer.jsx';
import packageJson from '../../../package.json';

// checked at act() call time - safe to set after the imports
window.IS_REACT_ACT_ENVIRONMENT = true;

const STAMP = {
    sha: '2bf62baf93979144d8dd99162deabb95e2119a27',
    short_sha: '2bf62baf',
    dirty: true,
    build_number: '20261111-02',
    version: '3.2.2',
    built_at: '2026-11-12T10:27:44.536Z',
};

const m_roots = [];
function fn_render(element) {
    const view = document.createElement('div');
    document.body.appendChild(view);
    const root = createRoot(view);
    m_roots.push(root);
    act(() => { root.render(element); });
    return view;
}

const real_fetch = global.fetch;
let fetch_mock;

beforeEach(() => {
    fetch_mock = jest.fn();
    global.fetch = fetch_mock;
});

afterEach(() => {
    global.fetch = real_fetch;
    m_roots.splice(0).forEach((root) => act(() => root.unmount()));
    document.body.innerHTML = '';
});

async function fn_flush() {
    await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
    });
}

describe('ClssFooterControl build stamp (WC-0060)', () => {
    test('shows build_number and short sha from /version.json, with dirty', async () => {
        fetch_mock.mockResolvedValue({ ok: true, json: async () => STAMP });
        const view = fn_render(<ClsFooterControl />);
        await fn_flush();
        const text = view.querySelector('footer').textContent;
        expect(text).toContain('build:20261111-02 2bf62baf');
        expect(text).toContain('dirty');
    });

    test('omits dirty when the stamp is clean', async () => {
        fetch_mock.mockResolvedValue({ ok: true, json: async () => ({ ...STAMP, dirty: false }) });
        const view = fn_render(<ClsFooterControl />);
        await fn_flush();
        const text = view.querySelector('footer').textContent;
        expect(text).toContain('build:20261111-02 2bf62baf');
        expect(text).not.toContain('dirty');
    });

    test('falls back to package.json build_number when /version.json fails', async () => {
        fetch_mock.mockResolvedValue({ ok: false });
        const view = fn_render(<ClsFooterControl />);
        await fn_flush();
        const text = view.querySelector('footer').textContent;
        // WC-0097: read the fallback from package.json - a deploy bumps
        // build_number, so a pinned value breaks the test
        expect(text).toContain(`build:${packageJson.build_number}`);
        expect(text).not.toContain('2bf62baf');
    });
});
