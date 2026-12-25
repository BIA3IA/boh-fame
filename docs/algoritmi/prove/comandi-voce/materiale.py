"""Material of the second final test (docs/algoritmi/voce-cucina.md): PCM streams and what is in them, in $VC/web/fin.
FLEURS it_it wav files (split train) are read from $VC/fleurs/trainx."""
import glob,json,os,random
from sintesi import *
from testi import *
W='dispensa'; O=R+'web/fin/'; os.makedirs(O,exist_ok=True)
NAT=['paola','serena','nicola']; SEEN={5,12,21,33,58,77,101,140,166,199,250,277,305,350,410,444,480,530,555,590,622,700,777,850}  # used while tuning
ACC=random.Random(2026).sample([i for i in range(904) if i not in SEEN],8); V=NAT+[f'L{i}' for i in ACC]
def save(n,x,ev,**k): (np.clip(x,-1,1)*32767).astype('<i2').tofile(O+n+'.pcm'); json.dump(dict(ev=ev,sec=len(x)/SR,**k),open(O+n+'.ev.json','w'),ensure_ascii=False)
S2="""Passo quattro. Versa il brodo un mestolo alla volta.|Dispensa, avanti.|Dispensa avanti! E intanto scalda il forno.|Se vuoi proseguire, di' dispensa avanti.|Riponi il riso in dispensa. Avanti con il condimento.|Dispensa, indietro.|Per tornare al passo di prima, di' dispensa indietro.|Dispensa ripeti!|Non hai sentito? Di' dispensa, ripeti.|Passo cinque. Unisci il formaggio e spegni il fuoco.|Il riso è pronto. Dispensa avanti.|Dispensa avanti. Dispensa indietro. Dispensa ripeti.|Copri con la pellicola. Dispensa, avanti.|Ripeti. Avanti. Indietro.|Togli il burro dalla dispensa. Indietro resta solo la farina.|Passo sei. Ripeti gli strati e vai avanti finché finisce la besciamella.""".split('|')
def fleurs(sp):
    import soundfile as sf,glob
    fs=sorted(glob.glob(f'{R}fleurs/{sp}x/**/*.wav',recursive=True)); buf=[];n=0;part=0;tot=0
    for i,f in enumerate(fs):
        a=sf.read(f,dtype='float32')[0]; buf+=[a,np.zeros(SR//2,np.float32)]; n+=len(a)+SR//2; tot+=len(a)
        if n>=42*60*SR or i==len(fs)-1: save(f'fl_{sp}{part}',np.concatenate(buf),[],speech=tot/SR); part+=1;n=0;tot=0;buf=[]
def cmds2():
    P=[(',','.'),('','.'),(',','!'),('','!')]; c=[]
    for w in CMDS:
        for v in NAT: c+=[(w,v,tts(v,f'{W.capitalize()}{p} {w}{q}',s)) for p,q in P for s in(.9,1.2)]
        for i in ACC: c+=[(w,f'L{i}',tts(f'L{i}',f'{W.capitalize()}{p} {w}.',1.05)) for p in(',','')]
    return c
def main():
    print('voices',V); c=cmds2(); random.Random(31).shuffle(c); print('cmds',len(c))
    for j,(n,s,k) in enumerate((('cmd_clean',None,0),('cmd_15',15,0),('cmd_10',10,0),('cmd_5',5,0),('cmd_15room',15,1))): x,e=stream(c,s,5000+j,reverb=bool(k)); save('B_'+n,x,e)
    T=TEST2_WORDS+TEST2_SENT; T=[t[0].upper()+t[1:] for t in T]
    for r in(0,1):
        for j,(n,s) in enumerate((('clean',None),('15',15),('5',5))):
            q=[('neg',t,tts(V[(i*5+j*3+r*7)%len(V)],t)) for i,t in enumerate(T)]; random.Random(60+j+r*3).shuffle(q); x,e=stream(q,s,6000+j+10*r); save(f'B_neg{r}_{n}',x,e); print(r,n,round(len(x)/SR/60,1))
    rng=np.random.default_rng(99); HOLD=1.0
    for lv,db in(('loud',6),('soft',-6)):
        parts=[np.zeros(SR)]; pos=SR; ev=[]; marks=[]; usr={(w,v):tts(v,f'{W.capitalize()} {w}.',1.05) for w in CMDS for v in NAT}
        for k,(v,t) in enumerate([(v,t) for v in NAT for t in S2]):
            a=tts(v,t); wet=room(a,rng,rt=.6)*10**(db/20); d=int(rng.uniform(0,.35)*SR); late=int(rng.uniform(0,.25)*SR)
            seg=np.zeros(d+len(wet)); seg[d:]=wet; ev.append(('read',t,pos/SR,(pos+len(seg))/SR)); marks+=[[pos+late,True],[pos+len(a)+int(HOLD*SR),False]]
            parts.append(seg); pos+=len(seg); g=int(max(0,len(a)+HOLD*SR-len(seg))+rng.uniform(.3,.8)*SR); parts.append(np.zeros(g)); pos+=g
            w=CMDS[k%3]; u=usr[w,NAT[(k+1)%3]]; ev.append((w,'user',pos/SR,(pos+len(u))/SR)); g=int(rng.uniform(1.5,2)*SR); parts+=[u,np.zeros(g)]; pos+=len(u)+g
        x=np.concatenate(parts); x=x+.06*10**(-25/20)*np.concatenate([kitchen(min(len(x)-i,SR*60),rng) for i in range(0,len(x),SR*60)]); save('B_read_'+lv,x,ev,marks=marks)
    fleurs('train')
if __name__=='__main__': main()
