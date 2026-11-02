import {
    fn_generateZigzag, fn_polygonArea, fn_longestEdgeHeading, fn_distance,
    fn_normalizeSurveyParams, fn_circleToRing, fn_compassName,
} from '../js_plan_survey.js';

// ~200 m x ~100 m box near Riyadh (lat 24.7): 0.00179 deg lat ~ 200 m,
// 0.00098 deg lng ~ 100 m at this latitude.
const c_lat0 = 24.7, c_lng0 = 46.7;
const c_box = [
    { lat: c_lat0, lng: c_lng0 },
    { lat: c_lat0 + 0.00179, lng: c_lng0 },
    { lat: c_lat0 + 0.00179, lng: c_lng0 + 0.00098 },
    { lat: c_lat0, lng: c_lng0 + 0.00098 },
];

describe('fn_generateZigzag', () => {
    test('north-south lines over a box alternate direction', () => {
        const r = fn_generateZigzag(c_box, { spacing: 20, angle: 0 });
        expect(r.error).toBeNull();
        // ~100 m wide / 20 m spacing -> 5 lines, 2 waypoints per line
        expect(r.lineCount).toBe(5);
        expect(r.points).toHaveLength(10);
        // first line goes north (ascending), second comes back south
        expect(r.points[1].lat).toBeGreaterThan(r.points[0].lat);
        expect(r.points[3].lat).toBeLessThan(r.points[2].lat);
        // every point is inside the box (lng) and on its N/S edges (lat)
        for (const p of r.points) {
            expect(p.lng).toBeGreaterThanOrEqual(c_lng0 - 1e-9);
            expect(p.lng).toBeLessThanOrEqual(c_lng0 + 0.00098 + 1e-9);
        }
        // path ~ 5 * 200 m legs + 4 * 20 m turns
        expect(r.distance).toBeGreaterThan(1000);
        expect(r.distance).toBeLessThan(1150);
    });

    test('lines are spaced by the requested distance', () => {
        const r = fn_generateZigzag(c_box, { spacing: 20, angle: 0 });
        const d = fn_distance(r.points[1], r.points[2]);
        expect(d).toBeGreaterThan(19.5);
        expect(d).toBeLessThan(20.5);
    });

    test('east-west lines over the same box', () => {
        const r = fn_generateZigzag(c_box, { spacing: 20, angle: 90 });
        expect(r.lineCount).toBe(10);
        expect(Math.abs(r.points[0].lat - r.points[1].lat)).toBeLessThan(1e-9);
    });

    test('inset shortens and overshoot extends each line', () => {
        const base = fn_generateZigzag(c_box, { spacing: 20 });
        const inset = fn_generateZigzag(c_box, { spacing: 20, inset: 10 });
        const over = fn_generateZigzag(c_box, { spacing: 20, overshoot: 10 });
        const leg = (r) => fn_distance(r.points[0], r.points[1]);
        expect(leg(inset)).toBeCloseTo(leg(base) - 20, 0);
        expect(leg(over)).toBeCloseTo(leg(base) + 20, 0);
    });

    test('start corners give four different first waypoints', () => {
        const firsts = [0, 1, 2, 3].map((c) => {
            const p = fn_generateZigzag(c_box, { spacing: 20, startCorner: c }).points[0];
            return `${p.lat.toFixed(6)},${p.lng.toFixed(6)}`;
        });
        expect(new Set(firsts).size).toBe(4);
    });

    test('concave (U-shaped) border yields multiple segments per line', () => {
        // U open to the north: two 40 m arms around a 40 m gap
        const d = 0.00036; // ~40 m lng at this latitude? close enough for the test
        const u = [
            { lat: c_lat0, lng: c_lng0 },
            { lat: c_lat0, lng: c_lng0 + 3 * d },
            { lat: c_lat0 + 0.00179, lng: c_lng0 + 3 * d },
            { lat: c_lat0 + 0.00179, lng: c_lng0 + 2 * d },
            { lat: c_lat0 + 0.0005, lng: c_lng0 + 2 * d },
            { lat: c_lat0 + 0.0005, lng: c_lng0 + d },
            { lat: c_lat0 + 0.00179, lng: c_lng0 + d },
            { lat: c_lat0 + 0.00179, lng: c_lng0 },
        ];
        const r = fn_generateZigzag(u, { spacing: 10, angle: 90 });
        expect(r.error).toBeNull();
        // lines across the arms produce 4 points; across the base only 2
        expect(r.points.length).toBeGreaterThan(r.lineCount * 2);
    });

    test('rejects degenerate input', () => {
        expect(fn_generateZigzag(c_box.slice(0, 2), {}).error).not.toBeNull();
        expect(fn_generateZigzag(c_box, { spacing: 0 }).error).not.toBeNull();
        expect(fn_generateZigzag(c_box, { spacing: 20, inset: 500 }).error).not.toBeNull();
    });

    test('accepts [lat,lng] arrays and a closing vertex', () => {
        const arr = c_box.map((p) => [p.lat, p.lng]);
        arr.push(arr[0]);
        expect(fn_generateZigzag(arr, { spacing: 20 }).points).toHaveLength(10);
    });
});

describe('helpers', () => {
    test('area of the box is ~200 m x ~100 m', () => {
        const a = fn_polygonArea(c_box);
        expect(a).toBeGreaterThan(19000);
        expect(a).toBeLessThan(21000);
    });

    test('longest edge of a N-S box is heading 0', () => {
        expect(fn_longestEdgeHeading(c_box)).toBeCloseTo(0, 0);
    });

    test('params from string inputs are normalised', () => {
        const p = fn_normalizeSurveyParams({ alt: '50', spacing: 'x', angle: '-90', startCorner: '7', frameType: '0' });
        expect(p.alt).toBe(50);
        expect(p.spacing).toBe(20);
        expect(p.angle).toBe(270);
        expect(p.startCorner).toBe(0);
        expect(p.frameType).toBe(0);
    });

    test('circle ring points sit on the radius', () => {
        const c = { lat: c_lat0, lng: c_lng0 };
        const ring = fn_circleToRing(c, 100, 12);
        expect(ring).toHaveLength(12);
        for (const p of ring) expect(fn_distance(c, p)).toBeCloseTo(100, 0);
    });

    test('compass name', () => {
        const c = { lat: c_lat0, lng: c_lng0 };
        expect(fn_compassName(c, { lat: c_lat0 - 0.001, lng: c_lng0 - 0.001 })).toBe('SW');
        expect(fn_compassName(c, { lat: c_lat0 + 0.001, lng: c_lng0 })).toBe('N');
    });
});
