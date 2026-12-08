// Single source of truth for Stage water geometry, flock clearance, and wake parameters.
// Zero Three.js or DOM dependencies so simulation, wake tracking, and rendering share exact values.

export const Y_WATER = -22.0;
export const Z_WATER_NEAR = 95.0;
export const Z_WATER_FAR = -130.0;

export const WATER_MIN_CLEARANCE = 1.5;
export const WATER_LIFT_ZONE = 8.0;
export const STAGE_CENTER_OFFSET_Y = -8.0;

export const SWOOP_HEIGHT_THRESHOLD = 11.0;
export const MAX_WAKES = 8;
export const WAKE_LIFETIME_SEC = 2.6;
export const WAKE_SPAWN_COOLDOWN_SEC = 0.28;
export const WAKE_MIN_SPACING = 14.0;
export const WAKE_SCAN_STRIDE = 16;
