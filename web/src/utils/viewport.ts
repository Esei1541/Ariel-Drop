// Portrait viewports and narrow windows use the stacked mobile layout. Below 600px the width alone
// decides, because an open virtual keyboard makes a portrait phone wider than tall.
export const MOBILE_MEDIA_QUERY = '(max-width: 599px), (orientation: portrait)';

/** True when the primary pointing device is a mouse or trackpad rather than touch. */
export const FINE_POINTER_MEDIA_QUERY = '(pointer: fine)';
