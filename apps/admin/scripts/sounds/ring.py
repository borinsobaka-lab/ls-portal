# Мелодия входящего звонка (public/sounds/ring.mp3): перелив маримбы, 3 с — играет по кругу.
# python3 ring.py out.wav && ffmpeg -i out.wav -c:a libmp3lame -b:a 96k ring.mp3
import numpy as np, wave, sys
sr=48000; T=3.0; n=int(sr*T); sig=np.zeros(n)
def note(start,f,amp=1.0,tau=0.28):
    i=int(start*sr); u=np.arange(n-i)/sr
    env=np.minimum(u/0.004,1)*np.exp(-u/tau)
    y=np.sin(2*np.pi*f*u)+0.35*np.exp(-u/0.09)*np.sin(2*np.pi*2*f*u)+0.22*np.exp(-u/0.04)*np.sin(2*np.pi*4*f*u)
    sig[i:]+=amp*env*y
E5,G5,A5,B5,D6,E6=659.25,783.99,880.0,987.77,1174.66,1318.51
step=0.15
for k,f in enumerate([E5,B5,G5,B5,E6,B5]): note(k*step,f)
for k,f in enumerate([D6,A5,G5,A5,D6,E6]): note(1.0+k*step,f)
# хвост гаснет к концу — круг без щелчка
t=np.arange(n)/sr; sig*=np.clip((T-t)/0.25,0,1)
sig=np.tanh(sig/np.max(np.abs(sig))*1.6); sig=sig/np.max(np.abs(sig))*0.85
w=wave.open(sys.argv[1],'w');w.setnchannels(1);w.setsampwidth(2);w.setframerate(sr)
w.writeframes((sig*32767).astype('<i2').tobytes());w.close()
