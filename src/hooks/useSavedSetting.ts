import { type Dispatch, type SetStateAction, useEffect, useState } from "react";

/**
 * useState that keeps its value in this browser between visits. A stored value that is missing,
 * unreadable or fails `isValid` is ignored in favour of `initial`.
 */
export function useSavedSetting<T extends string | number | boolean>(
  key: string,
  initial: T,
  isValid: (value: unknown) => value is T
): [T, Dispatch<SetStateAction<T>>] {
  const [value, setValue] = useState<T>(() => {
    try {
      const stored = localStorage.getItem(key);
      const parsed: unknown = stored === null ? undefined : JSON.parse(stored);
      return isValid(parsed) ? parsed : initial;
    } catch {
      return initial;
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {
      /* storage blocked: the setting still applies until the page closes */
    }
  }, [key, value]);
  return [value, setValue];
}

export const isSavedFlag = (value: unknown): value is boolean => typeof value === "boolean";
export const isSavedAmount = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value > 0;
