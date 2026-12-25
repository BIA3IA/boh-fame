// WASM SIMD replacements for the scalar f2c BLAS kernels Kaldi spends its time in. Column-major, f2c calling convention.
#include <wasm_simd128.h>
#include <stdlib.h>
#include <string.h>
#define MR 8
#define NR 4
#define KC 256
#define MC 128
static int T(const char*c){return *c=='T'||*c=='t'||*c=='C'||*c=='c';}
static float *PA,*PB;static size_t nB;
static void kern(int k,const float*a,const float*b,float al,float*c,int ldc,int m,int n){
  v128_t r[8];for(int i=0;i<8;i++)r[i]=wasm_f32x4_splat(0);
  v128_t r0=r[0],r1=r0,r2=r0,r3=r0,r4=r0,r5=r0,r6=r0,r7=r0;
  for(int p=0;p<k;p++,a+=MR,b+=NR){v128_t x=wasm_v128_load(a),y=wasm_v128_load(a+4),q;
#define S(j,u,v) q=wasm_v128_load32_splat(b+j);u=wasm_f32x4_add(u,wasm_f32x4_mul(x,q));v=wasm_f32x4_add(v,wasm_f32x4_mul(y,q));
    S(0,r0,r1)S(1,r2,r3)S(2,r4,r5)S(3,r6,r7)}
  v128_t A=wasm_f32x4_splat(al);r[0]=r0;r[1]=r1;r[2]=r2;r[3]=r3;r[4]=r4;r[5]=r5;r[6]=r6;r[7]=r7;
  if(m==MR&&n==NR)for(int j=0;j<NR;j++,c+=ldc){wasm_v128_store(c,wasm_f32x4_add(wasm_v128_load(c),wasm_f32x4_mul(A,r[2*j])));wasm_v128_store(c+4,wasm_f32x4_add(wasm_v128_load(c+4),wasm_f32x4_mul(A,r[2*j+1])));}
  else{float t[MR*NR];for(int j=0;j<8;j++)wasm_v128_store(t+4*j,wasm_f32x4_mul(A,r[j]));for(int j=0;j<n;j++)for(int i=0;i<m;i++)c[i+j*ldc]+=t[i+j*MR];}}
void sgemm_(char*ta,char*tb,int*m_,int*n_,int*k_,float*al,float*a,int*lda_,float*b,int*ldb_,float*be,float*c,int*ldc_){
  int m=*m_,n=*n_,k=*k_,lda=*lda_,ldb=*ldb_,ldc=*ldc_,tA=T(ta),tB=T(tb);
  if(m<=0||n<=0)return;
  if(*be!=1.f)for(int j=0;j<n;j++){float*p=c+(size_t)j*ldc;if(*be==0.f)memset(p,0,sizeof(float)*m);else for(int i=0;i<m;i++)p[i]*=*be;}
  if(k<=0||*al==0.f)return;
  if(!PA)PA=malloc(sizeof(float)*KC*(MC+MR));size_t nb=(size_t)KC*(n+NR);if(nb>nB){free(PB);PB=malloc(sizeof(float)*nb);nB=nb;}
  for(int p0=0;p0<k;p0+=KC){int kc=k-p0<KC?k-p0:KC;float*q=PB;
    for(int j=0;j<n;j+=NR)for(int p=p0;p<p0+kc;p++)for(int x=0;x<NR;x++)*q++=j+x<n?(tB?b[j+x+(size_t)p*ldb]:b[p+(size_t)(j+x)*ldb]):0.f;
    for(int i0=0;i0<m;i0+=MC){int mc=m-i0<MC?m-i0:MC;q=PA;
      for(int i=i0;i<i0+mc;i+=MR){int w=i0+mc-i<MR?i0+mc-i:MR;for(int p=p0;p<p0+kc;p++){if(!tA&&w==MR){const float*s=a+i+(size_t)p*lda;wasm_v128_store(q,wasm_v128_load(s));wasm_v128_store(q+4,wasm_v128_load(s+4));}else for(int x=0;x<MR;x++)q[x]=x<w?(tA?a[p+(size_t)(i+x)*lda]:a[i+x+(size_t)p*lda]):0.f;q+=MR;}}
      for(int j=0;j<n;j+=NR)for(int i=0;i<mc;i+=MR)kern(kc,PA+(size_t)i*kc,PB+(size_t)j*kc,*al,c+i0+i+(size_t)j*ldc,ldc,mc-i<MR?mc-i:MR,n-j<NR?n-j:NR);}}
  return;}
void saxpy_(int*n_,float*al,float*x,int*ix,float*y,int*iy){int n=*n_;float a=*al;if(n<=0||a==0.f)return;
  if(*ix==1&&*iy==1){int i=0;v128_t A=wasm_f32x4_splat(a);for(;i+4<=n;i+=4)wasm_v128_store(y+i,wasm_f32x4_add(wasm_v128_load(y+i),wasm_f32x4_mul(A,wasm_v128_load(x+i))));for(;i<n;i++)y[i]+=a*x[i];return;}
  int p=*ix<0?(1-n)**ix:0,q=*iy<0?(1-n)**iy:0;for(int i=0;i<n;i++,p+=*ix,q+=*iy)y[q]+=a*x[p];return;}
static float dot(int n,const float*x,const float*y){v128_t s=wasm_f32x4_splat(0);int i=0;for(;i+4<=n;i+=4)s=wasm_f32x4_add(s,wasm_f32x4_mul(wasm_v128_load(x+i),wasm_v128_load(y+i)));float r=wasm_f32x4_extract_lane(s,0)+wasm_f32x4_extract_lane(s,1)+wasm_f32x4_extract_lane(s,2)+wasm_f32x4_extract_lane(s,3);for(;i<n;i++)r+=x[i]*y[i];return r;}
void sgemv_(char*t,int*m_,int*n_,float*al,float*a,int*lda_,float*x,int*ix,float*be,float*y,int*iy){int m=*m_,n=*n_,lda=*lda_,tr=T(t),ly=tr?n:m,lx=tr?m:n;if(m<=0||n<=0)return;
  float*Y=*iy<0?y+(size_t)(1-ly)**iy:y,*X=*ix<0?x+(size_t)(1-lx)**ix:x;if(*be!=1.f)for(int i=0;i<ly;i++)Y[i**iy]=*be==0.f?0.f:Y[i**iy]**be;if(*al==0.f)return;
  for(int j=0;j<n;j++){float*c=a+(size_t)j*lda;if(tr){float r;if(*ix==1)r=dot(m,c,X);else{r=0;for(int i=0;i<m;i++)r+=c[i]*X[i**ix];}Y[j**iy]+=*al*r;}
    else{float v=*al*X[j**ix];if(v!=0.f){int o=1;if(*iy==1)saxpy_(&m,&v,c,&o,Y,&o);else for(int i=0;i<m;i++)Y[i**iy]+=v*c[i];}}}
  return;}
