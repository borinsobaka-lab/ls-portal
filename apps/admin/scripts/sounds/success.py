# Звук успеха (public/sounds/success.mp3): задача выполнена, курс пройден, статья опубликована.
# Подъём 360 → 460 Гц,
# затем арпеджио соль — до — ми (784, 1047, 1318 Гц), последняя нота звенит.
# python3 success.py out.wav && ffmpeg -i out.wav -c:a libmp3lame -b:a 96k success.mp3
import numpy as np, wave, sys
sr=48000; T=0.62; n=int(sr*T); t=np.arange(n)/sr
def tone(start,f0,f1,glide,tau,amp,att=0.004,length=None):
    u=t-start; m=u>=0; y=np.zeros(n); uu=u[m]
    f=f0+(f1-f0)*np.clip(uu/glide,0,1) if glide else np.full_like(uu,f0)
    ph=2*np.pi*np.cumsum(f)/sr
    env=np.minimum(uu/att,1)*np.exp(-uu/tau)
    if length: env*=np.clip((start+length-t[m])/0.008,0,1)
    y[m]=amp*env*(np.sin(ph)+0.08*np.sin(2*ph))
    return y
sig=(tone(0.000,350,465,0.055,0.03,0.30,att=0.012,length=0.062)
    +tone(0.060,784,784,0,0.019,0.85,length=0.072)
    +tone(0.130,1047,1047,0,0.021,0.85,length=0.072)
    +tone(0.200,1318.5,1318.5,0,0.075,0.95))
sig*=np.clip((T-t)/0.03,0,1)
sig=sig/np.max(np.abs(sig))*0.7
w=wave.open(sys.argv[1],'w');w.setnchannels(1);w.setsampwidth(2);w.setframerate(sr)
w.writeframes((sig*32767).astype('<i2').tobytes());w.close()
