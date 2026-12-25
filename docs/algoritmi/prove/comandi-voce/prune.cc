// prune in_inner_const.fst syms.tsv words.txt out_HCLr.fst out_Gr.fst
#include <fst/fstlib.h>
#include <fst/matcher-fst.h>
#include <fst/label-reachable.h>
#include <fstream>
#include <iostream>
#include <map>
#include <set>
using namespace fst; using namespace std;
int main(int c,char**v){
  VectorFst<StdArc> f; { ifstream i(v[1],ios::binary); unique_ptr<StdConstFst> k(StdConstFst::Read(i,FstReadOptions(v[1]))); f=*k; }
  map<string,int> sy; map<int,string> inv; { ifstream i(v[2]); string w; int k; while(i>>w>>k){sy[w]=k; inv[k]=w;} }
  set<int> keep{0}; vector<string> ws; { ifstream i(v[3]); string w; while(i>>w){ if(!sy.count(w)){cerr<<"missing "<<w<<"\n";continue;} keep.insert(sy[w]); ws.push_back(w);} }
  set<int> extra;
  for(StateIterator<StdFst> s(f);!s.Done();s.Next()){ vector<StdArc> a; for(ArcIterator<StdFst> i(f,s.Value());!i.Done();i.Next()){ auto x=i.Value(); if(keep.count(x.olabel)) a.push_back(x); else if(!inv.count(x.olabel)) extra.insert(x.olabel);} f.DeleteArcs(s.Value()); for(auto&x:a) f.AddArc(s.Value(),x);}
  cerr<<"labels without a word: "<<extra.size()<<"\n";
  Connect(&f); size_t na=0; for(StateIterator<StdFst> s(f);!s.Done();s.Next()) na+=f.NumArcs(s.Value());
  cerr<<"states "<<f.NumStates()<<" arcs "<<na<<"\n";
  FLAGS_save_relabel_opairs=string(v[4])+".pairs";
  StdOLabelLookAheadFst l(f); l.Write(v[4]);
  map<int,int> re; { ifstream i(string(v[4])+".pairs"); int a,b; while(i>>a>>b) re[a]=b; }
  SymbolTable t("words"); t.AddSymbol("<eps>",0); int mx=0; for(auto&p:re) mx=max(mx,p.second);
  for(auto&w:ws){int k=sy[w]; t.AddSymbol(w, re.count(k)?re[k]:++mx);} 
  VectorFst<StdArc> g; g.AddState(); g.SetStart(0); g.SetFinal(0,0); for(auto&w:ws) g.AddArc(0,StdArc(t.Find(w),t.Find(w),0,0)); ArcSort(&g,ILabelCompare<StdArc>()); g.SetInputSymbols(&t); g.SetOutputSymbols(&t); StdConstFst(g).Write(v[5]);
}
