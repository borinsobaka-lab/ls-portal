# Звук «отметка» (public/sounds/tick.mp3): короткий стеклянный щелчок ~25 мс,
# основные призвуки 2,1 и 3,3 кГц, снизу ~490 Гц. Пункт чек-листа и ошибка.
# python3 tick.py out.wav && ffmpeg -i out.wav -c:a libmp3lame -b:a 96k tick.mp3
import numpy as np, wave, sys
sr=48000; T=0.06; n=int(sr*T); t=np.arange(n)/sr
parts=[(2126,1.0,0.0040),(3292,0.78,0.0034),(2207,0.68,0.0042),(486,0.42,0.0060),
       (3373,0.38,0.0030),(2046,0.28,0.0040),(2287,0.28,0.0038)]
sig=sum(a*np.exp(-t/d)*np.sin(2*np.pi*f*t+i) for i,(f,a,d) in enumerate(parts))
sig*=np.minimum(t/0.0004,1)
sig*=np.clip((T-t)/0.01,0,1)
sig=sig/np.max(np.abs(sig))*0.7
w=wave.open(sys.argv[1],'w');w.setnchannels(1);w.setsampwidth(2);w.setframerate(sr)
w.writeframes((sig*32767).astype('<i2').tobytes());w.close()
