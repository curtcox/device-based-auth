/** An ISO instant as the seconds since the epoch that grants and vectors use. */
export const t = iso => Math.floor(Date.parse(iso) / 1000);
