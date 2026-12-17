# Звук отправки сообщения (public/sounds/send.mp3): «плоп» капли, высота
# скользит вверх ~400 → 900 Гц за 45 мс.
# python3 send.py out.wav && ffmpeg -i out.wav -c:a libmp3lame -b:a 96k send.mp3
import numpy as np, wave, sys
sr=48000; T=0.12; n=int(sr*T); t=np.arange(n)/sr
f=400+300*(1-np.exp(-t/0.004))+200*np.clip((t-0.01)/0.04,0,1)
ph=2*np.pi*np.cumsum(f)/sr
env=np.minimum(t/0.0008,1)*(0.55*np.exp(-t/0.004)+0.6*np.exp(-np.maximum(t-0.012,0)/0.0095))
sig=env*(np.sin(ph)+0.12*np.sin(2*ph))
sig*=np.clip((T-t)/0.01,0,1)
sig=sig/np.max(np.abs(sig))*0.7
w=wave.open(sys.argv[1],'w');w.setnchannels(1);w.setsampwidth(2);w.setframerate(sr)
w.writeframes((sig*32767).astype('<i2').tobytes());w.close()
