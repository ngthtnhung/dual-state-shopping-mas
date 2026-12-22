import { useLocale } from "../../i18n";
import { Button } from "./Button";

interface PaginationProps {
  label: string;
  page: number;
  totalPages: number;
  onChange: (page: number) => void;
  loading?: boolean;
  testIds?: [string, string];
}

export function Pagination({ label, page, totalPages, onChange, loading, testIds }: PaginationProps) {
  const { t, number, language } = useLocale();
  const first = language === "vi" ? "Trang đầu" : "First page";
  const last = language === "vi" ? "Trang cuối" : "Last page";
  if (totalPages <= 1) return null;
  return (
    <nav className="page-controls" aria-label={label} aria-busy={loading}>
      <Button size="sm" variant="secondary" aria-label={first} title={first}
        disabled={loading || page <= 1} onClick={() => onChange(1)}>«</Button>
      <Button size="sm" variant="secondary" aria-label={t("Previous")} title={t("Previous")}
        data-testid={testIds?.[0]} disabled={loading || page <= 1} onClick={() => onChange(page - 1)}>
        ‹
      </Button>
      <span aria-live="polite" aria-atomic="true" className="tabular-nums">
        {t("Page")} {number(page)} / {number(totalPages)}
      </span>
      <Button size="sm" variant="secondary" aria-label={t("Next")} title={t("Next")}
        data-testid={testIds?.[1]} disabled={loading || page >= totalPages} onClick={() => onChange(page + 1)}>
        ›
      </Button>
      <Button size="sm" variant="secondary" aria-label={last} title={last}
        disabled={loading || page >= totalPages} onClick={() => onChange(totalPages)}>»</Button>
    </nav>
  );
}
