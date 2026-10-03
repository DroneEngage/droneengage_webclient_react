/**
 * The project pins no @types/leaflet. The P4B-03 dev preview helper
 * (geoPreview.ts) is the only TS file that touches the package, and only
 * through a thin draw surface — a shorthand ambient module keeps it
 * 'any'-typed instead of pulling in the full typings for one file.
 */
declare module 'leaflet';
