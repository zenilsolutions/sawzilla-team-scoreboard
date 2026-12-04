// ShipStation login ids are GUIDs ("0C0FFEE1-ABCD-..."). Different ShipStation
// endpoints don't always agree on upper/lower case, so every id is compared in
// one form: trimmed lower case. Use uid() wherever a login id is stored or matched.

/** A login id in its one comparable form, or null when there isn't one. */
export const uid = v => (v == null || v === '' ? null : String(v).trim().toLowerCase());
