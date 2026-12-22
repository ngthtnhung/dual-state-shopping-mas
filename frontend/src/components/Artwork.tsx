import { useLocale } from "../i18n";

const paths = {
  laptop: "M4 16V5h16v11M2 19h20M9 11l2 2 4-5",
  catalog: "M3 6l9-4 9 4-9 4zM3 11l9 4 9-4M3 16l9 5 9-5",
  review: "M3 4h18v13H9l-5 4v-4H3zM7 9h10M7 12h6",
  query: "M16 10a6 6 0 1 1-12 0 6 6 0 1 1 12 0M15 15l6 6",
  ask: "M8 8a4 4 0 1 1 6 3.5Q12 13 12 15M12 19v.1",
  warn: "M12 3L2 20h20zM12 9v4M12 16v.2",
  ai: "M12 2v3M5 6h14q2 0 2 2v9q0 2-2 2H9l-4 3v-3q-2 0-2-2V8q0-2 2-2M9 11v2M15 11v2",
  spec: "M5 5h14v14H5zM9 9h6v6H9zM9 2v3M15 2v3M9 19v3M15 19v3M2 9h3M2 15h3M19 9h3M19 15h3",
};

export type Art = keyof typeof paths;

export function Mark({ name }: { name: Art }) {
  return <svg className="mark" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={paths[name]} />
  </svg>;
}

export function StoreHero() {
  const vi = useLocale().language === "vi";
  const benefits = [
    ["catalog", vi ? "Kho laptop" : "Laptop catalog", vi ? "Nhiều thương hiệu" : "Multiple brands"],
    ["spec", vi ? "Lọc cấu hình" : "Spec filters", "RAM, SSD, " + (vi ? "màn hình" : "display")],
    ["review", vi ? "Đánh giá" : "Reviews", vi ? "Từ người dùng" : "From users"],
    ["ai", vi ? "Trợ lý AI" : "AI advisor", vi ? "Tư vấn theo nhu cầu" : "Personalized advice"],
  ] as const;
  return <>
    <div className="hero-track">
    <div className="store-intro">
      <small>Laptop Advisory</small>
      <h1>{vi ? <>Chọn laptop<br/>đúng nhu cầu</> : <>Find the right<br/>laptop for you</>}</h1>
      <p>{vi ? "Tìm theo ngân sách, cấu hình và trải nghiệm thực tế của người dùng." :
        "Explore laptops by budget, specs and real user experiences."}</p>
      <a href="#storefront" onClick={event => {
        const catalog = document.getElementById("storefront");
        if (!catalog) return;
        event.preventDefault();
        catalog.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
        catalog.querySelector("input")?.focus({ preventScroll: true });
      }}>{vi ? "Khám phá laptop" : "Explore laptops"}</a>
    </div>
    </div>
    <div className="benefits">
      {benefits.map(([name, title, note]) => <div key={name}><Mark name={name}/><div><strong>{title}</strong><span>{note}</span></div></div>)}
    </div>
  </>;
}
