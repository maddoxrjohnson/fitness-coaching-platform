/** A count with its noun: "1 file", "3 files". `many` is the plural when it is not the noun with an "s". */
export const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;
