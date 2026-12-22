from pathlib import Path
import json
import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt
from matplotlib.ticker import PercentFormatter
root=Path('outputs/sol-study')
summary=json.loads((root/'summary.json').read_bytes())
pairs=[r for r in summary if r[7]]
fig,ax=plt.subplots(figsize=(7.15,2.18))
ax.set_axisbelow(True)
ax.xaxis.grid(True,color='#dbe2ea',lw=.65)
for i, (col,color,label) in enumerate([(8,'#71849a','Original run'),(9,'#00766c','Revised run')]):
    y=[j+(i-.5)*.36 for j in range(len(pairs))]
    values=[r[col]/r[7] for r in pairs]
    ax.barh(y,values,height=.31,color=color,label=label)
    for pos,r,v in zip(y,pairs,values):
        ax.text(v+.014,pos,f'{r[col]}/{r[7]}',va='center',fontsize=9.5,color='#10283f')
ax.set_yticks(range(len(pairs)),[r[0] for r in pairs])
ax.set_xticks([0,.25,.5,.75,1])
ax.set_xlim(0,1.18)
ax.invert_yaxis()
ax.xaxis.set_major_formatter(PercentFormatter(1))
ax.spines[:].set_visible(False)
ax.tick_params(length=0,pad=5,labelsize=10)
ax.legend(frameon=False,ncol=2,loc='lower center',bbox_to_anchor=(.5,.96),fontsize=10)
fig.subplots_adjust(left=.135,right=.98,top=.82,bottom=.15)
fig.savefig(root/'paired_ids.png',dpi=380)
