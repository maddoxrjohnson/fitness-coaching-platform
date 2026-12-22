const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Whether text could be a row's id. Checked before a query, as Postgres refuses other text with an error rather than finding nothing. */
export const isUuid = (s: string): boolean => UUID.test(s);
