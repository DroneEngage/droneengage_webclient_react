/* eslint-disable testing-library/no-unnecessary-act, testing-library/no-container */
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { ClssCtrlAUDIO } from '../jsc_ctrl_audio.jsx';

window.IS_REACT_ACT_ENVIRONMENT = true;

const mock_api_calls = {
    request_sound_list: [],
    text_to_speech: [],
    play_file: [],
    stop_file: [],
};

jest.mock('../../../js/state/session.js', () => ({
    fn_getAndruavFacade: () => ({
        API_requestSoundList: (...args) => mock_api_calls.request_sound_list.push(args),
        API_soundTextToSpeech: (...args) => mock_api_calls.text_to_speech.push(args),
        API_soundPlayFile: (...args) => mock_api_calls.play_file.push(args),
        API_soundStopFile: (...args) => mock_api_calls.stop_file.push(args),
    }),
}));

jest.mock('../../../js/store/unitStore.js', () => ({
    subscribeUnitField: () => () => {},
}));

jest.mock('../../../js/hooks/EventBridge.jsx', () => ({
    EventBridge: () => null,
}));

function fn_unit(is_de = true) {
    return {
        getPartyID: () => 'unit1',
        fn_getIsDE: () => is_de,
        m_Sound: {
            m_files: [
                { n: 'Beep', f: 'sound_box/beep.wav' },
                { n: 'Siren', f: 'sound_box/siren.mp3' },
            ],
        },
    };
}

const mock_roots = [];

function fn_render(unit = fn_unit()) {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    act(() => {
        root.render(<ClssCtrlAUDIO p_unit={unit} />);
    });
    mock_roots.push(root);
    return { container, root, unit };
}

function fn_click(element) {
    act(() => {
        element.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
}

beforeEach(() => {
    mock_api_calls.request_sound_list.length = 0;
    mock_api_calls.text_to_speech.length = 0;
    mock_api_calls.play_file.length = 0;
    mock_api_calls.stop_file.length = 0;
});

afterEach(() => {
    while (mock_roots.length > 0) {
        const root = mock_roots.pop();
        act(() => {
            root.unmount();
        });
    }
    document.body.innerHTML = '';
});

test('requests the unit sound library and renders the redesigned sections', () => {
    const { container } = fn_render();

    expect(mock_api_calls.request_sound_list).toHaveLength(1);
    expect(container.querySelector('textarea.form-control')).not.toBeNull();
    expect(container.querySelector('select#unit1_aln')).not.toBeNull();
    expect(container.querySelector('button[title="Speak the text on the unit"]').textContent).toContain('Speak on unit');
    expect(container.querySelector('button[title="Play selected sound on the unit"]')).not.toBeNull();
    expect(container.querySelector('button[title="Stop sound playback on the unit"]')).not.toBeNull();
    expect(container.querySelector('p.bg-danger')).toBeNull();
});

test('speak sends the current text, language, pitch and volume', () => {
    const { container, unit } = fn_render();

    const language_select = container.querySelector('#unit1_aln');
    act(() => {
        language_select.value = 'ar';
        language_select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    container.querySelector('#unit1atxt').value = 'hello unit';
    container.querySelector('#unit1prng').value = '30';
    container.querySelector('#unit1vrng').value = '70';
    fn_click(container.querySelector('button[title="Speak the text on the unit"]'));

    expect(mock_api_calls.text_to_speech).toHaveLength(1);
    expect(mock_api_calls.text_to_speech[0]).toEqual([unit, 'hello unit', 'ar', 30, 70]);
});

test('play and stop send the same sound commands as before', () => {
    const { container, unit } = fn_render();

    container.querySelector('#unit1asnd').value = 'sound_box/siren.mp3';
    fn_click(container.querySelector('button[title="Play selected sound on the unit"]'));
    fn_click(container.querySelector('button[title="Stop sound playback on the unit"]'));

    expect(mock_api_calls.play_file).toEqual([[unit, 'sound_box/siren.mp3']]);
    expect(mock_api_calls.stop_file).toEqual([[unit]]);
});

test('non-DE units disable only the sound-file select', () => {
    const { container } = fn_render(fn_unit(false));

    expect(container.querySelector('#unit1asnd').disabled).toBe(true);
    expect(container.querySelector('button[title="Play selected sound on the unit"]').disabled).toBe(false);
    expect(container.querySelector('button[title="Stop sound playback on the unit"]').disabled).toBe(false);
    expect(container.querySelector('button[title="Speak the text on the unit"]').disabled).toBe(false);
});
