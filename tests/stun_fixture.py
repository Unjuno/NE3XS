"""Test-only STUN binding responder. Loopback only, no data relay."""
import socket,struct,threading
def start():
 s=socket.socket(socket.AF_INET,socket.SOCK_DGRAM)
 s.bind(('127.0.0.1',0))
 def run():
  while True:
   b,(ip,p)=s.recvfrom(2048)
   if ip!='127.0.0.1' or len(b)<20 or b[:2]!=b'\0\1' or b[4:8]!=bytes.fromhex('2112a442'):continue
   s.sendto(struct.pack('!HH',257,12)+b[4:20]+struct.pack('!HHHHI',32,8,1,p^0x2112,0x7f000001^0x2112a442),(ip,p))
 threading.Thread(target=run,daemon=True).start()
 return "stun:127.0.0.1:"+str(s.getsockname()[1])
