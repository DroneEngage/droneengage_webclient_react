import React from 'react';

import { DIALOG_ICONS } from '../../js/config/assets.js';
import { EVENTS as js_event } from '../../js/events/js_eventList.js';
import { EventBridge } from '../../js/hooks/EventBridge.jsx';
import * as js_andruavMessages from '../../js/protocol/messages/js_andruavMessages.js';
import { AndruavClientFacade } from '../../js/protocol/server_comm/js_andruav_facade.js';

const CONST_MESH_TREE_REFRESH_INTERVAL_MS = 10000;

export function fn_formatMeshBackAt(p_back_at) {
    if (typeof p_back_at !== 'number' || Number.isFinite(p_back_at) !== true) {
        return 'not known';
    }

    const v_date = new Date(p_back_at);
    if (Number.isNaN(v_date.getTime()) === true) {
        return 'not known';
    }

    return v_date.toISOString().replace('T', ' ').replace('.000Z', ' UTC').replace('Z', ' UTC');
}

export function fn_flattenMeshTree(p_tree) {
    const v_rows = [];

    function fn_walk(p_node, p_parent_id, p_depth) {
        if (p_node === null || p_node === undefined || typeof p_node !== 'object') return;
        if (p_depth > 32) return;
        if (typeof p_node.server_id !== 'string' || p_node.server_id.trim() === '') return;

        let v_parent_left = null;
        if (p_node.parent_left !== null && p_node.parent_left !== undefined && typeof p_node.parent_left === 'object') {
            if (typeof p_node.parent_left.reason === 'string' && p_node.parent_left.reason.trim() !== '') {
                v_parent_left = {
                    server_id: typeof p_node.parent_left.server_id === 'string' ? p_node.parent_left.server_id : null,
                    reason: p_node.parent_left.reason,
                    back_at: typeof p_node.parent_left.back_at === 'number' ? p_node.parent_left.back_at : null,
                };
            }
        }

        v_rows.push({
            server_id: p_node.server_id,
            level: typeof p_node.level === 'number' ? p_node.level : null,
            parent_id: p_parent_id,
            depth: p_depth,
            link_state: typeof p_node.link_state === 'string' ? p_node.link_state : null,
            parent_left: v_parent_left,
        });

        const v_children = Array.isArray(p_node.children) === true ? p_node.children : [];
        v_children.forEach((v_child) => fn_walk(v_child, p_node.server_id, p_depth + 1));
    }

    fn_walk(p_tree, null, 0);
    return v_rows;
}

function fn_linkStateClass(p_link_state) {
    if (p_link_state === 'connected') return 'bg-success';
    if (p_link_state === 'down') return 'bg-danger';
    return 'bg-secondary';
}

export class ClssMeshTreeView extends React.Component {
    constructor() {
        super();
        this.state = {
            m_tree: null,
            m_error: null,
            isMinimized: false,
        };

        this.m_flag_mounted = false;
        this.m_refreshTimer = null;
    }

    componentDidMount() {
        this.m_flag_mounted = true;
        this.fn_queryMeshTree();
        this.m_refreshTimer = setInterval(() => this.fn_queryMeshTree(), CONST_MESH_TREE_REFRESH_INTERVAL_MS);
    }

    componentWillUnmount() {
        this.m_flag_mounted = false;
        if (this.m_refreshTimer !== null) {
            clearInterval(this.m_refreshTimer);
            this.m_refreshTimer = null;
        }
    }

    fn_queryMeshTree() {
        try {
            AndruavClientFacade.API_queryMeshTree();
        } catch (e) {
            if (this.m_flag_mounted === true) {
                this.setState({ m_error: 'query failed' });
            }
        }
    }

    fn_onSocketStatus(p_params) {
        if (this.m_flag_mounted !== true) return;
        if (p_params === null || p_params === undefined) return;

        if (p_params.status === js_andruavMessages.CONST_SOCKET_STATUS_REGISTERED) {
            this.fn_queryMeshTree();
            return;
        }

        if (p_params.status === js_andruavMessages.CONST_SOCKET_STATUS_DISCONNECTED
            || p_params.status === js_andruavMessages.CONST_SOCKET_STATUS_UNREGISTERED
            || p_params.status === js_andruavMessages.CONST_SOCKET_STATUS_ERROR
            || p_params.status === js_andruavMessages.CONST_SOCKET_STATUS_FREASH) {
            this.setState({ m_tree: null, m_error: null });
        }
    }

    fn_onMeshTreeState(p_payload) {
        if (this.m_flag_mounted !== true) return;
        if (p_payload === null || p_payload === undefined || typeof p_payload !== 'object') return;
        if (p_payload.sc !== js_andruavMessages.CONST_TYPE_AndruavSystem_QueryServer_SubCmd_Mesh_Tree) return;

        if (p_payload.st === 'ok' && p_payload.tree !== null && p_payload.tree !== undefined && typeof p_payload.tree === 'object') {
            this.setState({ m_tree: p_payload.tree, m_error: null });
        } else {
            this.setState({ m_error: typeof p_payload.st === 'string' ? p_payload.st : 'error' });
        }
    }

    fn_toggleMinimize() {
        this.setState((p_prev_state) => ({ isMinimized: !p_prev_state.isMinimized }));
    }

    fn_renderRow(p_row) {
        const v_link_state = p_row.link_state !== null ? p_row.link_state : (p_row.depth === 0 ? 'local' : 'unknown');
        const v_indent = p_row.depth * 18;
        const v_parent_text = p_row.parent_id !== null ? p_row.parent_id : '—';

        return (
            <div key={'mesh_server_' + p_row.server_id} className='py-1 border-bottom border-secondary border-opacity-25' data-testid={'mesh-server-' + p_row.server_id}>
                <div className='d-flex align-items-center'>
                    <span className='text-truncate fw-bold' style={{ paddingLeft: v_indent + 'px' }}>{p_row.server_id}</span>
                    <span className={'badge ms-auto ' + fn_linkStateClass(v_link_state)}>{v_link_state}</span>
                </div>
                <div className='small text-muted' style={{ paddingLeft: v_indent + 'px' }}>
                    level {p_row.level !== null ? p_row.level : '—'} · parent {v_parent_text}
                </div>
                {p_row.parent_left !== null
                    ? <div className='small text-warning' style={{ paddingLeft: v_indent + 'px' }}>
                        parent left: {p_row.parent_left.reason} · back: {fn_formatMeshBackAt(p_row.parent_left.back_at)}
                    </div>
                    : null}
            </div>
        );
    }

    render() {
        const v_rows = fn_flattenMeshTree(this.state.m_tree);

        return (
            <div key='mesh_tree_main' className='mb-3 padding_zero'>
                <EventBridge eventName={js_event.EE_MeshTreeState} onEvent={(p_payload) => this.fn_onMeshTreeState(p_payload)} />
                <EventBridge eventName={js_event.EE_onSocketStatus} onEvent={(p_params) => this.fn_onSocketStatus(p_params)} />
                <div className='card-header user-select-none py-1 border-bottom border-light rounded-top txt-theme-aware'>
                    <strong>Server mesh</strong>
                    <button type='button' className='btn btn-sm btn-link txt-theme-aware float-end p-0 ms-2' onClick={() => this.fn_toggleMinimize()}>
                        {this.state.isMinimized ? DIALOG_ICONS.MAXIMIZE : DIALOG_ICONS.MINIMIZE}
                    </button>
                    <button type='button' className='btn btn-sm btn-link txt-theme-aware float-end p-0 ms-2 bi bi-arrow-clockwise' title='Refresh server mesh' onClick={() => this.fn_queryMeshTree()}>
                    </button>
                </div>
                <div style={{ display: this.state.isMinimized ? 'none' : 'block' }}>
                    {v_rows.length === 0
                        ? <div className='small text-muted py-2 px-1'>
                            {this.state.m_error !== null ? 'Server mesh report error: ' + this.state.m_error : 'No server mesh report yet'}
                        </div>
                        : <div className='px-1'>
                            {v_rows.map((v_row) => this.fn_renderRow(v_row))}
                        </div>}
                </div>
            </div>
        );
    }
}

export default ClssMeshTreeView;
