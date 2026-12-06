import * as js_session from '../../js/state/session.js';
import { subscribeUnitField } from '../../js/store/unitStore.js';

function fn_getUnits()
{
    const v_unitList = js_session.fn_getAndruavUnitList();
    return v_unitList ? (v_unitList.fn_getUnitsSorted() || []) : [];
}

function fn_getDefinedUnitPartyIDs()
{
    return fn_getUnits()
        .filter((p_unit) => p_unit !== null && p_unit !== undefined && p_unit.m_defined === true)
        .map((p_unit) => p_unit.getPartyID())
        .filter((p_partyID) => !!p_partyID);
}

export function fn_reconcileDefinedUnits(p_component)
{
    if (p_component.m_flag_mounted === false) return ;

    const v_definedPartyIDs = fn_getDefinedUnitPartyIDs();
    if (v_definedPartyIDs.length === 0) return ;

    p_component.setState((prevState) => {
        const v_missing = v_definedPartyIDs.filter((p_partyID) => prevState.andruavUnitPartyIDs.includes(p_partyID) !== true);
        if (v_missing.length === 0) return null;
        return {
            andruavUnitPartyIDs: prevState.andruavUnitPartyIDs.concat(v_missing),
            m_update: prevState.m_update + 1
        };
    });
}

export function fn_showDefinedUnit(p_component, p_partyID)
{
    if (p_component.m_flag_mounted === false) return ;

    const v_unitList = js_session.fn_getAndruavUnitList();
    const v_unit = v_unitList ? v_unitList.fn_getUnit(p_partyID) : null;
    if (v_unit === null || v_unit === undefined || v_unit.m_defined !== true) return ;

    p_component.setState((prevState) => ({
        andruavUnitPartyIDs: prevState.andruavUnitPartyIDs.includes(p_partyID) === true
            ? prevState.andruavUnitPartyIDs
            : prevState.andruavUnitPartyIDs.concat([p_partyID]),
        m_update: prevState.m_update + 1
    }));
}

export class ClssDefinedUnitWatcher {
    constructor(p_onUnitDefined)
    {
        this.m_onUnitDefined = p_onUnitDefined;
        this.m_definedUnsubs = new Map();
    }

    fn_clear(p_partyID)
    {
        const v_unsub = this.m_definedUnsubs.get(p_partyID);
        if (v_unsub) v_unsub();
        this.m_definedUnsubs.delete(p_partyID);
    }

    fn_sync()
    {
        const v_units = fn_getUnits();
        const v_present = new Set();

        v_units.forEach((p_unit) => {
            if (p_unit === null || p_unit === undefined) return ;
            const c_partyID = p_unit.getPartyID();
            if (!c_partyID) return ;
            v_present.add(c_partyID);

            if (p_unit.m_defined === true)
            {
                this.fn_clear(c_partyID);
                return ;
            }

            if (this.m_definedUnsubs.has(c_partyID) !== true)
            {
                const v_unsub = subscribeUnitField(c_partyID, 'm_defined', () => {
                    this.fn_clear(c_partyID);
                    this.m_onUnitDefined(c_partyID);
                });
                this.m_definedUnsubs.set(c_partyID, v_unsub);
            }
        });

        Array.from(this.m_definedUnsubs.keys()).forEach((p_partyID) => {
            if (v_present.has(p_partyID) !== true) this.fn_clear(p_partyID);
        });
    }

    fn_dispose()
    {
        this.m_definedUnsubs.forEach((p_unsub) => p_unsub());
        this.m_definedUnsubs.clear();
    }
}
