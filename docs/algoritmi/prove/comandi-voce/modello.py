"""Cuts the Italian Vosk model down to the words of grammar.json. Usage: python3 -I modello.py <vosk-model-small-it-0.22> <prune binary> <out dir>
prune: g++ -O2 -std=c++17 prune.cc against OpenFst 1.8.0 (sources of fst/lib)."""
import json,os,shutil,struct,subprocess,sys,tempfile
model,prune,out=sys.argv[1:4]
grammar=json.load(open(os.path.join(os.path.dirname(os.path.abspath(__file__)),'grammar.json')))
def symbols(b):
    p=b.index(b'\x74\xfb\xb2\x7e')+4; n,=struct.unpack_from('<i',b,p); p+=4+n; _,size=struct.unpack_from('<qq',b,p); p+=16; d={}
    for _ in range(size):
        n,=struct.unpack_from('<i',b,p); s=b[p+4:p+4+n].decode(); p+=4+n; d[s],=struct.unpack_from('<q',b,p); p+=8
    return d
shutil.copytree(model,out)
with tempfile.TemporaryDirectory() as t:
    d=symbols(open(model+'/graph/Gr.fst','rb').read())
    open(t+'/syms','w').write(''.join(f'{w} {k}\n' for w,k in d.items() if w and ' ' not in w))
    open(t+'/words','w').write('\n'.join(dict.fromkeys(w for g in grammar for w in g.split()))+'\n')
    b=open(model+'/graph/HCLr.fst','rb').read(); open(t+'/inner.fst','wb').write(b[b.index(b'\x5a\xd1\x9f\x1a')+4:])
    subprocess.run([prune,t+'/inner.fst',t+'/syms',t+'/words',out+'/graph/HCLr.fst',out+'/graph/Gr.fst'],check=True)
os.remove(out+'/graph/HCLr.fst.pairs')
