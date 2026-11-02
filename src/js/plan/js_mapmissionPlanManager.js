/**
 * What remains of the classic plan manager (MP-0367). The survey manager and
 * dialog are its only readers: with no plan tabs left there is never a current
 * plan, so they report 'no active plan'.
 */
class ClssAndruavMissionPlanManager {
    /** @returns {null} there are no plan tabs in the V2 planner */
    fn_getCurrentMission() {
        return null;
    }
}

export const js_mapmission_planmanager = new ClssAndruavMissionPlanManager();
