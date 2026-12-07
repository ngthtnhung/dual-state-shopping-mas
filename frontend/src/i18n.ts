import { createContext, useContext } from "react";
import { vi } from "./locales/vi";

export type Language = "en" | "vi";
export const LanguageContext = createContext<Language>("en");

export function useLocale() {
  const language = useContext(LanguageContext);
  const t = (label: string): string => language === "vi" && Object.hasOwn(vi, label) ? vi[label] : label;
  const number = (value: number): string => value.toLocaleString(language === "vi" ? "vi-VN" : "en-US");
  return { language, t, number };
}
