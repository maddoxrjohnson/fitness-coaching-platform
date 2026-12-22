import { useSyncExternalStore } from "react";

const noSubscribe = () => () => {};

/**
 * False in the server render and until the page is ready. A form's button waits for it: before then onSubmit is not
 * attached, so a submit would be the browser's own.
 */
export const useHydrated = (): boolean => useSyncExternalStore(noSubscribe, () => true, () => false);
