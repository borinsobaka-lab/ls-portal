# Звук удаления портала (public/sounds/delete.mp3): шелест-«сминание».
# python3 delete.py out.wav && ffmpeg -i out.wav -c:a libmp3lame -b:a 96k delete.mp3
import numpy as np, wave, sys
sr=48000; T=0.55; n=int(sr*T); t=np.arange(n)/sr
rng=np.random.default_rng(7)
def biquad(x,kind,f,q):
    w=2*np.pi*f/sr; a=np.sin(w)/(2*q); c=np.cos(w)
    if kind=='bp': b=[a,0,-a]
    elif kind=='lp': b=[(1-c)/2,1-c,(1-c)/2]
    else: b=[(1+c)/2,-(1+c),(1+c)/2]
    A=[1+a,-2*c,1-a]; b=np.array(b)/A[0]; A=np.array(A)/A[0]
    y=np.zeros_like(x); x1=x2=y1=y2=0.0
    for i,v in enumerate(x):
        o=b[0]*v+b[1]*x1+b[2]*x2-A[1]*y1-A[2]*y2
        x2,x1,y2,y1=x1,v,y1,o; y[i]=o
    return y
# envelope: rise to peak at 0.15s, exp decay
pk=0.15
env=np.where(t<pk,(t/pk)**1.6,np.exp(-(t-pk)/0.065))
env*=np.clip(t/0.004,0,1)
# body: low noise with slow amplitude wobble (crumple)
wob=np.interp(t,np.linspace(0,T,40),rng.uniform(0.35,1,40))
body=biquad(biquad(rng.standard_normal(n),'lp',320,0.8),'lp',320,0.8)*wob
# crackle grains around 1kHz
imp=np.zeros(n)
dens=env*4000  # grains per second
p=dens/sr
hits=rng.random(n)<p
imp[hits]=rng.uniform(-1,1,hits.sum())
crk=biquad(biquad(imp,'bp',1050,1.4),'bp',1400,1.2)
# airy top
air=biquad(rng.standard_normal(n),'hp',2500,0.7)
def norm(x): return x/np.max(np.abs(x))
mid=biquad(biquad(rng.standard_normal(n),'bp',1000,0.9),'bp',1000,0.9)*wob
sig=env*(0.35*norm(body)+0.45*norm(crk)+0.35*norm(mid)+0.06*norm(air))
sig=biquad(biquad(sig,'hp',110,0.7),'hp',110,0.7)
sig=sig/np.max(np.abs(sig))*0.6
w=wave.open(sys.argv[1],'w');w.setnchannels(1);w.setsampwidth(2);w.setframerate(sr)
w.writeframes((sig*32767).astype('<i2').tobytes());w.close()
