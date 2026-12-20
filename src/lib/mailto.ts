/**
 * A mail link to an address someone typed. It passed the site's loose check, which allows characters such as "?" and
 * "&" that would start a mail link's own fields, so everything but the at sign is escaped.
 */
export const mailto = (email: string) => `mailto:${encodeURIComponent(email).replace(/%40/g, "@")}`;
