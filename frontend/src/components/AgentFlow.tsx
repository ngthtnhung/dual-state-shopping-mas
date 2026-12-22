import { useEffect, useRef, useState } from "react";
import type { TurnDTO } from "../api/types";
import { useLocale } from "../i18n";
import { Mark, type Art } from "./Artwork";

export function AgentFlow({ turn, compact = false }: { turn: TurnDTO; compact?: boolean }) {
  const { language, number } = useLocale();
  const vi = language === "vi";
  const { trace, decision } = turn;
  const steps = trace.actions_taken;
  const last = steps.length - 1;
  const [index, setIndex] = useState(() => window.matchMedia("(prefers-reduced-motion: reduce)").matches ? last : 0);
  const [visible, setVisible] = useState(false);
  const panel = useRef<HTMLOListElement>(null);

  useEffect(() => {
    const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting), { threshold: 0.25 });
    if (panel.current) observer.observe(panel.current);
    return () => observer.disconnect();
  }, []);

  const playing = visible && index < last;
  const remaining = useRef(1800);
  useEffect(() => {
    if (!playing) return;
    const started = performance.now();
    let finished = false;
    const timer = window.setTimeout(() => {
      finished = true;
      remaining.current = 1800;
      setIndex(index + 1);
    }, remaining.current);
    return () => {
      window.clearTimeout(timer);
      if (!finished) remaining.current = Math.max(0, remaining.current - (performance.now() - started));
    };
  }, [playing, index]);

  const { query_state: query, catalog_state: catalog } = trace;
  const labels: Record<string, [Art, string, string]> = {
    ANALYZE_QUERY: ["query", vi ? "Phân tích yêu cầu" : "Query analysis",
      vi ? `Xác định ${query.hard_constraints.length} ràng buộc và ${query.target_attributes.length} tiêu chí.` :
        `Found ${query.hard_constraints.length} constraints and ${query.target_attributes.length} target attributes.`],
    RETRIEVE_AND_PROFILE: ["catalog", vi ? "Đối chiếu danh mục" : "Catalog profiling",
      vi ? `Lọc từ ${number(catalog.preliminary_candidate_count)} xuống ${number(catalog.candidate_count)} máy và kiểm tra độ đầy đủ của dữ liệu.` :
        `Kept ${number(catalog.candidate_count)} of ${number(catalog.preliminary_candidate_count)} candidates and checked data coverage.`],
    ASK_CLARIFICATION: ["ask", vi ? "Hỏi thêm" : "Clarification",
      decision.clarification?.question || (vi ? "Cần làm rõ nhu cầu." : "More detail is needed.")],
    ACTIVATE_EVIDENCE_AGENTS: ["spec", vi ? "Tác tử thông số" : "Specification agent",
      vi ? "Tìm thông số trong mô tả của các máy đã lọc." : "Extracts specifications from the remaining product listings."],
    ACTIVATE_REVIEW_ABSA_AGENT: ["review", vi ? "Tác tử đánh giá" : "Review agent",
      vi ? `Quét ${number(trace.review_source_records_scanned)} đánh giá. ABSA phân tích cảm xúc theo từng khía cạnh.` :
        `Scanned ${number(trace.review_source_records_scanned)} reviews. ABSA analyzes sentiment by aspect.`],
    DISCLOSE_CONFLICT: ["warn", vi ? "Cảnh báo mâu thuẫn" : "Conflict disclosure",
      vi ? `Có ${trace.conflicts.length} mâu thuẫn cần lưu ý khi ra quyết định.` : `Found ${trace.conflicts.length} conflicts to disclose.`],
    SYNTHESIZE_DECISION: ["laptop", vi ? "Tổng hợp kết quả" : "Decision synthesis",
      decision.action === "ABSTAIN_DISCLOSE" ? (vi ? "Chưa đủ căn cứ để đề xuất." : "Insufficient support for a recommendation.") :
        (vi ? `Đề xuất ${decision.recommendations.length} máy dựa trên bằng chứng.` : `Recommended ${decision.recommendations.length} laptops based on the evidence.`)],
  };
  if (!steps.length) return null;
  if (compact) return (
    <ol className="past-flow">
      {steps.map((step, i) => {
        const [icon, title] = labels[step] ?? ["ai", step];
        return <li key={i}><Mark name={icon}/>{title}</li>;
      })}
    </ol>
  );
  return (
    <ol ref={panel} className="agent-flow" data-playing={visible} data-complete={index === last}>
      {steps.map((step, i) => {
        const [icon, title, explanation] = labels[step] ?? ["ai", step, ""];
        return <li key={i} aria-current={i === index ? "step" : undefined} data-done={i < index}>
          <div className="flow-node"><Mark name={icon}/></div>
          <div><strong>{title}</strong> <code>{step}</code><p>{explanation}</p></div>
        </li>;
      })}
    </ol>
  );
}
