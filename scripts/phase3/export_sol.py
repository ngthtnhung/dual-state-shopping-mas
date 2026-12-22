from pathlib import Path
import json
import hashlib
from statistics import mean
from scripts.phase3.prepare_sol import ROOT, OLD
from scripts.phase3 import benchmark as b
from scripts.phase4.prepare_annotation_workbook import create_annotation_workbook


def summary(rows):
    scored = [r['expected_behavior_met'] for r in rows if r['expected_behavior_met'] is not None]
    return dict(count=len(rows), expected_behavior_rate=mean(scored) if scored else None,
                expected_behavior_scored_cases=len(scored),
                clarification_rate=mean(r['system_action']=='ASK_CLARIFICATION' for r in rows) if scored else None,
                abstain_disclose_rate=mean(r['system_action']=='ABSTAIN_DISCLOSE' for r in rows) if scored else None,
                total_agent_calls=sum(r['agent_calls'] for r in rows),
                generation_calls=sum(r['generation_calls'] for r in rows),
                mean_latency_seconds=mean(r['latency_seconds'] for r in rows),
                prompt_tokens=sum(r['prompt_tokens'] for r in rows),
                output_tokens=sum(r['output_tokens'] for r in rows))


def export(data, names, folder):
    out = ROOT / folder
    out.mkdir(exist_ok=True)
    frozen = data['frozen_cases']
    rows = [r for r in data['results'] if r['baseline'] in names]
    assert len(rows)==len(names)*80
    metrics={}
    for name in names:
        cohort=[r for r in rows if r['baseline']==name]
        metrics[name]=summary(cohort)
        metrics[name]['scenario_metrics']={s:summary([r for r in cohort if r['scenario']==s])
                                            for s in ['S1','S2','S3','S4']}
    old=json.loads(OLD.read_bytes())
    sources=old['frozen_data']
    sources['case_manifest_sha256']=hashlib.sha256(json.dumps(frozen,sort_keys=True).encode()).hexdigest()
    report=dict(phase=3,model=data['model'],seed=42,case_count=len(frozen),frozen_cases=frozen,
                baselines=names,results=rows,metrics=metrics,frozen_data=sources,
                evaluation_mode='openai_shared_prompt_cache',
                latency_definition='Sum of unique provider durations assigned to each row, not end to end time.')
    path=out/'phase3_baseline_results.json'
    path.write_text(json.dumps(report),encoding='utf8')
    if folder=='main':
        create_annotation_workbook(path, ROOT/'Annotation_Sol.xlsx')
    for name, m in metrics.items():
        print(name,m['expected_behavior_rate'],m['total_agent_calls'],m['generation_calls'])


if __name__=='__main__':
    data=json.loads((ROOT/'complete.json').read_bytes())
    export(data,b.BASELINES,'main')
    export(data,(b.BASELINES[-1],*b.ABLATIONS),'ablation')
