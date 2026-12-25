"""Recognised commands, false ones and response time. Usage: VC=... python3 -I punteggio.py B_cmd_clean B_read_loud:_p"""
import json,os,sys,statistics as st
D=os.environ['VC']+'/web/fin/'
def sc(n,tag='',quiet=0):
    e=json.load(open(D+n+'.ev.json')); o=json.load(open(D+n+tag+'.out.json')); out=o['out']; r={}; used=set(); mis=[]; lat=[]; pos=[0,0]
    for k,v,s,t in e['ev']:
        if k in('neg','read'): continue
        g=r.setdefault('user' if v=='user' else 'acc' if v[0]=='L' else 'nat',[0,0]); g[1]+=1; h=[i for i,a in enumerate(out) if s<a[1]<t+.6]
        used|=set(h)
        if len(h)==1 and out[h[0]][0]==k: g[0]+=1; lat.append(out[h[0]][2]-t if not o.get('pace') else (out[h[0]][3]-o['t0'])/1000/o['pace']-t)
        else: mis.append((k,v,[out[i][0] for i in h]))
    fa=[(a[0],round(a[1],1),[x[1] for x in e['ev'] if x[2]-1<a[1]<x[3]+1]) for i,a in enumerate(out) if i not in used]
    print(n+tag,f"{e['sec']/60:.1f}min",r,'FALSE',len(fa),fa[:6],'lat med %.2f p95 %.2f'%(st.median(lat),sorted(lat)[int(.95*len(lat))]) if lat else '',mis if not quiet else len(mis))
for a in sys.argv[1:]: sc(*a.split(':'))
