# Звук входящего уведомления (public/sounds/notification.mp3): две ноты, ре — ля.
# python3 notification.py out.wav && ffmpeg -i out.wav -c:a libmp3lame -b:a 96k notification.mp3
import numpy as np, wave, sys
sr=48000; T=0.5; n=int(sr*T); t=np.arange(n)/sr
def note(start,f,tau,amp,h2):
    u=t-start; m=u>=0; y=np.zeros(n); uu=u[m]
    env=np.minimum(uu/0.003,1)*np.exp(-uu/tau)
    y[m]=amp*env*(np.sin(2*np.pi*f*uu)+h2*np.sin(2*np.pi*2*f*uu))
    return y
sig=note(0,587.33,0.023,0.8,0.13)+note(0.10,880.0,0.0625,1.0,0.17)
fade=np.clip((T-t)/0.03,0,1); sig*=fade
sig=sig/np.max(np.abs(sig))*0.7
w=wave.open(sys.argv[1],'w');w.setnchannels(1);w.setsampwidth(2);w.setframerate(sr)
w.writeframes((sig*32767).astype('<i2').tobytes());w.close()
