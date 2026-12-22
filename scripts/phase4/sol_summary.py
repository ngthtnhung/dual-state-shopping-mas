"""Postprocess only the completed Sol cache. No model calls and no human labels."""
import json
import csv
import re
from pathlib import Path
from openpyxl import load_workbook
from openpyxl.styles import Font, PatternFill, Alignment
from openpyxl.utils import get_column_letter

root = Path('outputs/sol-study')
original = json.loads(Path('reports/phase3/phase3_baseline_results.json').read_bytes())
new = json.loads((root/'complete.json').read_bytes())
names = original['baselines']
systems = names + [n for n in dict.fromkeys(r['baseline'] for r in new['results']) if n not in names]
labels = ['B1','B2','B3','B4','Dual State','Without catalog gate','Without early exit','Without review and conflict']


def matched(row):
    return {m['parent_asin'] for m in row['decision']['recommendations']
            if m['parent_asin'].upper() in row['response'].upper()}


def index(data):
    records = {}
    for row in data['results']:
        key = (row['baseline'], row['scenario'], row['query_id'])
        if key in records:
            raise ValueError(f'Duplicate benchmark record {key}')
        records[key] = row
    return records


before, after = index(original), index(new)
assert set(before).issubset(after) and len(before)==400 and len(after)==640
audit = []
for k, r in before.items():
    s = after[k]
    assert s['query']==r['query']
    if r['system_action']==s['system_action']=='RECOMMEND':
        audit.append([k[0],k[1],k[2],int(bool(matched(r))),int(bool(matched(s))),
                      ', '.join(sorted(matched(r))),', '.join(sorted(matched(s)))])
with (root/'paired_ids.csv').open('w', newline='', encoding='utf8') as out:
    writer=csv.writer(out)
    writer.writerow(['System','Stratum','Query','Original','Revised','Original IDs','Revised IDs'])
    writer.writerows(audit)
rows=[]
for name,label in zip(systems, labels):
    group=[r for r in new['results'] if r['baseline']==name]
    pairs=[a for a in audit if a[0]==name]
    scored=[r['expected_behavior_met'] for r in group if r['expected_behavior_met'] is not None]
    rows.append([label,len(group),sum(scored) if scored else None,
                 sum(r['agent_calls'] for r in group),sum(r['system_action']=='ASK_CLARIFICATION' for r in group),
                 sum(r['system_action']=='ABSTAIN_DISCLOSE' for r in group),
                 sum(r['system_action']=='RECOMMEND' for r in group),
                 len(pairs) or None,sum(a[3] for a in pairs) if pairs else None,
                 sum(a[4] for a in pairs) if pairs else None])
print(rows)
(root/'summary.json').write_text(json.dumps(rows), encoding='utf8')
book=load_workbook(root/'Annotation_Sol.xlsx')
ws=book['Annotation']
assert ws.max_row==401
for cells, r in zip(list(ws.rows)[1:],(r for r in new['results'] if r['baseline'] in names),strict=True):
    assert [c.value for c in cells[:3]]==[r['baseline'],r['query_id'],r['scenario']]
    assert cells[19].value==r['response'] and cells[20].value==r['followup_response']
    assert json.loads(cells[17].value)==r['prompt_evidence']
    assert cells[36].data_type=='f'
    for c in cells[:30]:
        if c.data_type=='f':
            c.data_type='s'
ws['AD1']='Provider seconds (shared calls)'
ws.freeze_panes='D2'
for col,width in [('D',45),('R',55),('T',60),('U',55),('AP',45)]:
    ws.column_dimensions[col].width=width
for i in range(2,402):
    ws.row_dimensions[i].height=108
book.remove(book['Ablation Comparison'])
s=book.create_sheet('Run overview',0)
s.append(['Configuration','Cases','Expected route','Agent calls','Clarify','Abstain','Recommend','Matched cases','Old ID hits','New ID hits'])
for row in rows:
    s.append(row)
notes=[
'Each row covers 80 scenarios. B1 generates directly and has no prescribed route.',
'Matched cases require RECOMMEND in both runs. A hit is an exact candidate ID in the initial response.',
'ID matching checks traceability only. It does not establish claim support or constraint satisfaction.',
'Annotation contains the five main systems. Columns AE through AP await review. AK calculates EGP.',
'Column R shows the evidence supplied to the generator. Full decision records are in the JSON files.',
'Identical inputs share a completion. Token and duration columns describe logical usage, not charges.',
'The last three rows are matched ablations. The full Dual State configuration is shared with the main run.']
for i, note in enumerate(notes,11):
    s.merge_cells(start_row=i,end_row=i,start_column=1,end_column=10)
    s.cell(i,1,note)
    s.row_dimensions[i].height=21
for i in range(1,11):
    s.column_dimensions[get_column_letter(i)].width=35 if i==1 else 15
for row in s.iter_rows(max_row=9):
    for cell in row:
        head=cell.row==1
        cell.font=Font(name='Calibri',size=11,bold=head or cell.row==6,color='FFFFFF' if head else '153753')
        cell.fill=PatternFill('solid',fgColor='193958' if head else 'D5EEE8' if cell.row==6 else 'F1F5F9' if cell.row%2==0 else 'FFFFFF')
        cell.alignment=Alignment(horizontal='left' if cell.column==1 else 'center',vertical='center',wrap_text=True)
    s.row_dimensions[row[0].row].height=34
s.freeze_panes='B2'
s.sheet_view.showGridLines=False
book.save(root/'Annotation_400_Sol.xlsx')
