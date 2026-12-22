import { useEffect, useRef } from "react";

/**
 * Runs `act` each time `value` changes: once per change, and not for the value the component starts with. An effect on
 * `value` alone is not enough for moving focus: Next keeps a page it navigates away from (React Activity) and re-runs
 * its effects on the way back, which would jump to an answer from the visit before.
 */
export function useOnChange<T>(value: T, act: (value: T) => void) {
  const seen = useRef(value);
  useEffect(() => {
    if (value === seen.current) return;
    seen.current = value;
    act(value);
    // Only a new value runs it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);
}
