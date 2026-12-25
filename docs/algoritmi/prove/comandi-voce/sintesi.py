"""Synthetic speech, kitchen noise, room echo and streams of clips: 16 kHz mono. Work files go in $VC (voices/, kok/, cache/)."""
import sys,os,hashlib,numpy as np,warnings
warnings.filterwarnings("ignore")
from scipy.signal import resample_poly,butter,sosfilt,fftconvolve
from piper_tts import PiperVoice,SynthesisConfig
R=os.environ['VC'].rstrip('/')+'/'; SR=16000
_v={}
def _pv(n):
    if n not in _v: _v[n]=PiperVoice.load(f'{R}voices/{n}.onnx')
    return _v[n]
_k=None
def _res(a,sr):
    from math import gcd; g=gcd(sr,SR); return resample_poly(a,SR//g,sr//g) if sr!=SR else a
def tts(voice,text,speed=1.0):
    """voice: paola|serena|riccardo|sara|nicola|L<libritts speaker id> (accented Italian)."""
    key=hashlib.md5(f'{voice}|{text}|{speed}'.encode()).hexdigest(); p=f'{R}cache/{key}.npy'
    if os.path.exists(p): return np.load(p)
    global _k
    if voice in('sara','nicola'):
        if _k is None:
            from kokoro_onnx import Kokoro; _k=Kokoro(R+'kok/kokoro-v1.0.int8.onnx',R+'kok/voices-v1.0.bin')
        a,sr=_k.create(text,voice={'sara':'if_sara','nicola':'im_nicola'}[voice],speed=speed,lang='it'); a=_res(np.asarray(a,dtype=np.float64),sr)
    else:
        n={'paola':'it_IT-paola-medium','serena':'it_IT-serena-medium','riccardo':'it_IT-riccardo-x_low'}.get(voice)
        cfg=dict(length_scale=1/speed)
        if n is None:
            v=_pv('en_US-libritts_r-medium'); cfg['speaker_id']=int(voice[1:]); ph=_pv('it_IT-paola-medium').phonemize(text)
        else: v=_pv(n); ph=v.phonemize(text)
        out=[]
        for s in ph:
            r=v.phoneme_ids_to_audio(v.phonemes_to_ids(s),SynthesisConfig(**cfg)); r=r[0] if isinstance(r,tuple) else r
            out+= [np.asarray(r,dtype=np.float64).ravel(),np.zeros(int(.12*v.config.sample_rate))]
        a=_res(np.concatenate(out),v.config.sample_rate)
    # trim silence, set active-speech RMS
    f=160; e=np.sqrt(np.mean(a[:len(a)//f*f].reshape(-1,f)**2,1)); on=np.where(e>e.max()*.03)[0]
    a=a[max(0,on[0]-3)*f:(on[-1]+4)*f]; e=np.sqrt(np.mean(a[:len(a)//f*f].reshape(-1,f)**2,1)); act=e[e>e.max()*.1]
    a=a/np.sqrt(np.mean(act**2))*.06; a=np.clip(a,-.95,.95).astype(np.float32)
    os.makedirs(R+'cache',exist_ok=True); np.save(p,a); return a
def kitchen(n,rng):
    """Hood (low broadband), frying (crackle), tap water, pans. Unit RMS."""
    w=rng.standard_normal(n); hood=sosfilt(butter(2,[80,900],'band',fs=SR,output='sos'),w); hood/=hood.std()
    fry=sosfilt(butter(2,2500,'high',fs=SR,output='sos'),rng.standard_normal(n)*(rng.random(n)<.004)*8+.05*rng.standard_normal(n)); fry/=fry.std()
    t=np.arange(n)/SR; water=sosfilt(butter(2,[600,5000],'band',fs=SR,output='sos'),rng.standard_normal(n))*(1+.5*np.sin(2*np.pi*.13*t+rng.random()*6)); water/=water.std()
    x=hood+.6*fry+.6*water
    for s in rng.integers(0,max(1,n-SR),max(1,n//(SR*4))):
        d=np.arange(int(.5*SR))/SR; c=sum(np.sin(2*np.pi*f*d)*np.exp(-d*rng.uniform(8,25)) for f in rng.uniform(700,5500,5)); x[s:s+len(d)]+=c[:max(0,min(len(d),n-s))]*rng.uniform(.8,2)
    return (x/x.std()).astype(np.float32)
def room(a,rng,rt=.4,direct=1.0):
    n=int(rt*SR); h=rng.standard_normal(n)*np.exp(-6.9*np.arange(n)/n)*.06; h[0]=direct; return fftconvolve(a,h)[:len(a)+n//2].astype(np.float32)
def stream(clips,snr,seed,gap=(1.0,2.0),reverb=False):
    """clips: (kind,text,wave). Returns wave and [(kind,text,start,end)] in seconds. snr None = clean (floor at 45 dB)."""
    rng=np.random.default_rng(seed); parts=[np.zeros(SR,np.float32)]; pos=SR; ev=[]
    for kind,text,a in clips:
        if reverb: a=room(a,rng)
        parts.append(a); ev.append((kind,text,pos/SR,(pos+len(a))/SR)); pos+=len(a)
        g=int(rng.uniform(*gap)*SR); parts.append(np.zeros(g,np.float32)); pos+=g
    parts.append(np.zeros(2*SR,np.float32)); x=np.concatenate(parts)
    lev=.06*10**(-(45 if snr is None else snr)/20); nz=np.concatenate([kitchen(min(len(x)-i,SR*60),rng) for i in range(0,len(x),SR*60)]) if snr is not None else rng.standard_normal(len(x)).astype(np.float32)
    return np.clip(x+lev*nz,-1,1).astype(np.float32),ev
