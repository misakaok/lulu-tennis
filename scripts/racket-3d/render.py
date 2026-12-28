# 球拍 3D 模型和渲染（Blender 5.2 的 bpy，Python 3.13）：python render.py <外形> <输出目录>，再跑 bake.py 出小程序用的图。
#   外形：mid 标准、thin 薄框小拍面、thick 厚框大拍面、dense 小拍面 18x20。尺寸按真拍（厘米），通用外形，不照某一款、不带标志。
#   换色的部件（漆、拍线、手胶、底胶、尾盖）用同一个灰度各渲染一遍浅色、深色，bake.py 从两张的差别里算出光影图。
import bpy, sys, os, math, json, numpy as np
from mathutils import Vector
SHAPE, OUT = sys.argv[1], sys.argv[2]
os.makedirs(OUT, exist_ok=True); OUT = os.path.join(OUT, SHAPE)
H, SPP = 1300, 64
K, FW, MAINS, CROSSES = {'mid': (1, 1.32, 16, 19), 'thin': (.965, 1.12, 16, 19), 'thick': (1.03, 1.56, 16, 19), 'dense': (.94, 1.12, 18, 20)}[SHAPE] # 拍头放大倍数、拍框正面宽、竖线、横线
LIGHT, DARK = '#E6E6E6', '#262626'
FRAME=ACC=STR=GRIP=BASE=TONE=LIGHT; G={}
bpy.ops.wm.read_factory_settings(use_empty=True)
S = bpy.context.scene
def lin(h): 
    c=[int(h[i:i+2],16)/255 for i in (1,3,5)]
    return tuple(x/12.92 if x<=.04045 else ((x+.055)/1.055)**2.4 for x in c)+(1,)
def mat(name, col, rough, coat=0, metal=0, spec=.5):
    m=bpy.data.materials.new(name); m.use_nodes=True; b=m.node_tree.nodes['Principled BSDF']
    b.inputs['Base Color'].default_value=lin(col); b.inputs['Roughness'].default_value=rough
    b.inputs['Metallic'].default_value=metal; b.inputs['Coat Weight'].default_value=coat; b.inputs['Coat Roughness'].default_value=.08
    b.inputs['Specular IOR Level'].default_value=spec
    return m,b
def mesh(name, V, F, m, smooth=True):
    me=bpy.data.meshes.new(name); me.from_pydata([tuple(v) for v in V],[],F); me.update()
    if smooth: me.polygons.foreach_set('use_smooth',[True]*len(me.polygons))
    o=bpy.data.objects.new(name,me); S.collection.objects.link(o); o.data.materials.append(m); return o
# 沿曲线扫一个截面：P 曲线点(x,y)，w 径向宽，d 厚度（z），截面是带倒角的超椭圆
def sweep(name,P,w,d,m,closed=False,exp=3.2,n=40,off=0.,z=0.):
    P=np.array(P,float); N=len(P); w=np.broadcast_to(w,N); d=np.broadcast_to(d,N)
    T=np.roll(P,-1,0)-np.roll(P,1,0) if closed else np.gradient(P,axis=0)
    T/=np.linalg.norm(T,axis=1)[:,None]; Nn=np.stack([T[:,1],-T[:,0]],1)
    a=np.linspace(0,2*np.pi,n,endpoint=False); c,s=np.cos(a),np.sin(a)
    X=np.sign(c)*abs(c)**(2/exp); Z=np.sign(s)*abs(s)**(2/exp)
    V=[];F=[]
    for i in range(N):
        for k in range(n):
            q=P[i]+Nn[i]*(X[k]*w[i]/2+off); V.append((q[0],q[1],Z[k]*d[i]/2+z))
    for i in range(N if closed else N-1):
        j=(i+1)%N
        for k in range(n): F.append((i*n+k,j*n+k,j*n+(k+1)%n,i*n+(k+1)%n))
    if not closed: F+= [tuple(range(n))[::-1], tuple((N-1)*n+k for k in range(n))]
    return mesh(name,V,F,m)
# —— 尺寸（厘米）：y 从拍尾 0 到拍头顶 68.6
A,B=12.25*K,16.75*K; CY=68.62-FW-B
def egg(t,g=0.): # 拍线区内沿外扩 g；下半略窄
    x=(A+g)*math.cos(t); y=(B+g)*math.sin(t)
    x*=1-.035*max(0,-math.sin(t))**1.5
    return x,CY+y
gc=FW/2
def bez(p0,p1,p2,p3,n): return [tuple((1-t)**3*np.array(p0)+3*(1-t)**2*t*np.array(p1)+3*(1-t)*t*t*np.array(p2)+t**3*np.array(p3)) for t in np.linspace(0,1,n)]
t0=math.radians(-38)
hoop=[egg(t,gc) for t in np.linspace(t0,math.pi-t0,260)]
p=np.array(hoop[0]); q=np.array(hoop[1]); tg=(p-q)/np.linalg.norm(p-q)
arm=bez(p,p+tg*9*(2-K),(1.22,28.6),(.84,22.2),90); arm+=[(.84-.10*t,22.2-4.8*t) for t in np.linspace(0,1,24)[1:]]  # 两臂在离黑胶圈约 4 厘米处合拢，下面是实心拍杆
left=[(-x,y) for x,y in arm]
path=arm[::-1][:-1]+hoop+left[1:]
P=np.array(path); u=np.clip((P[:,1]-18.7)/18,0,1)
wid=FW+(1.68-FW)*np.clip((37-P[:,1])/14,0,1); dep=2.1+.32*np.sin(np.pi*np.clip((P[:,1]-20)/48,0,1))
# —— 材质
paint,b=mat('paint',FRAME,.30,coat=1.)
cap,_=mat('cap',TONE,.42); plastic,_=mat('plastic','#141417',.42); rubber,_=mat('rubber','#18181B',.6)
stringM,sb=mat('string',STR,.28,coat=.4); sb.inputs['Subsurface Weight'].default_value=0
grip,gb=mat('grip',GRIP,.72); base,bb=mat('base',BASE,.62)
for m,bs in ((grip,gb),(base,bb)):
    nn=m.node_tree.nodes; no=nn.new('ShaderNodeTexNoise'); no.inputs['Scale'].default_value=14; no.inputs['Detail'].default_value=4
    bu=nn.new('ShaderNodeBump'); bu.inputs['Strength'].default_value=.35; bu.inputs['Distance'].default_value=.05
    tc=nn.new('ShaderNodeTexCoord'); m.node_tree.links.new(tc.outputs['Object'],no.inputs['Vector'])
    m.node_tree.links.new(no.outputs[0],bu.inputs['Height']); m.node_tree.links.new(bu.outputs[0],bs.inputs['Normal'])
# —— 拍框
def rib(P,w):
    P=np.array(P,float); T=np.gradient(P,axis=0); T/=np.linalg.norm(T,axis=1)[:,None]; N_=np.stack([T[:,1],-T[:,0]],1); w=np.broadcast_to(w,len(P))[:,None]/2
    return np.concatenate([P+N_*w,(P-N_*w)[::-1]]).round(2).tolist()
ix=sorted(set(list(range(0,len(P),5))+[len(P)-1])); G['frame']=rib(P[ix],wid[ix])
sweep('frame',P,wid,dep,paint,exp=3.1,n=64)
br=[egg(t,.55) for t in np.linspace(math.pi-t0-.10+0,2*math.pi+t0+.10,100)]
G['bridge']=rib(br[::3],1.3)
sweep('bridge',br,1.3,2.0,paint,exp=2.6,n=48)
sweep('shaft',[(0,y) for y in np.linspace(23.3,15.7,30)],np.concatenate([1.6*np.sqrt(np.linspace(.03,1,7)),np.linspace(1.65,2.6,23)]),2.02,paint,exp=2.8,n=64)
# 护线条：拍头顶外侧一条、内侧一圈浅槽
sweep('bumper',[egg(t,FW+.05) for t in np.linspace(math.radians(30),math.radians(150),160)],.30*np.clip(np.sin(np.linspace(0,np.pi,160))*3.5,.05,1),1.35,plastic,exp=4,off=-.06)
sweep('inner',[egg(t,.02) for t in np.linspace(0,2*math.pi,300,endpoint=False)],.10,.62,plastic,closed=True,exp=4)
# —— 拍线：16×19，中间密、边上疏，上下交织
def spaced(n,half,dense): 
    s=np.linspace(-1,1,n); return half*(s*(1-dense)+dense*s**3)
mx=spaced(MAINS,A*.865,.16); cy=CY+.2+spaced(CROSSES,B*.885,.12)
R=.078
def tube(name,pts,m,r=R,n=10):
    cu=bpy.data.curves.new(name,'CURVE'); cu.dimensions='3D'; cu.bevel_depth=r; cu.bevel_resolution=3
    sp=cu.splines.new('POLY'); sp.points.add(len(pts)-1)
    for i,p_ in enumerate(pts): sp.points[i].co=(*p_,1)
    sp.use_smooth=True; o=bpy.data.objects.new(name,cu); S.collection.objects.link(o); cu.materials.append(m); return o
def inside(x,y):
    s=(y-CY)/B
    if abs(s)>=1: return False
    k=1-.035*max(0,-s)**1.5; return abs(x)<A*k*math.sqrt(1-s*s)
def ends(f,lo,hi): # 二分找边界
    for _ in range(40):
        m_=(lo+hi)/2
        if f(m_): lo=m_
        else: hi=m_
    return lo
def weave(knots,sgn,lo,hi):
    ys=np.linspace(lo,hi,420); kx=np.concatenate([[knots[0]-1.6],knots,[knots[-1]+1.6]]); idx=np.interp(ys,kx,np.arange(len(kx)))
    return ys, sgn*R*.98*np.cos(np.pi*idx)
G['m']=[];G['c']=[]
for i,x in enumerate(mx):
    hi=ends(lambda y:inside(x,y),CY,CY+B); lo=ends(lambda y:inside(x,y),CY,CY-B)
    G['m'].append([round(float(v),2) for v in (x,lo,hi)])
    ys,z=weave(cy,1 if i%2 else -1,lo-.3,hi+.3); tube('m',[(x,y,zz) for y,zz in zip(ys,z)],stringM)
    for y,d in ((hi,-1),(lo,1)): tube('g',[(x,y-d*.1,0),(x,y+d*.28,0)],plastic,r=.13)
for j,y in enumerate(cy):
    h=ends(lambda x:inside(x,y),0,A)
    G['c'].append([round(float(v),2) for v in (y,-h,h)])
    xs,z=weave(mx,-1 if j%2 else 1,-h-.3,h+.3); tube('c',[(xx,y,zz) for xx,zz in zip(xs,z)],stringM)
    for x,d in ((h,-1),(-h,1)): tube('g',[(x-d*.1,y,0),(x+d*.28,y,0)],plastic,r=.13)
# —— 手柄：八角、螺旋缠绕（每一圈压着上一圈，一边是台阶）
def handle(name,y0,y1,m,extra,pitch,step,n=192,ny=900,slant=0.):
    V=[];F=[]; ys=np.linspace(y0,y1,ny); th=np.linspace(0,2*np.pi,n,endpoint=False)
    for y in ys:
        for t in th:
            yy=y+slant*math.sin(t)*((y-y0)/(y1-y0))**8
            w,d=1.65,1.43
            c,s=abs(math.cos(t)),abs(math.sin(t)); r=1/max(c/w,s/d,(c/w+s/d)/1.42)
            r2=1/((c/w)**7+(s/d)**7+((c/w+s/d)/1.40)**7)**(1/7)
            ph=((yy/pitch)+t/(2*np.pi))%1
            prof=step*(ph-.5) + step*.9*math.exp(-((ph-.965)/.035)**2) - step*1.1*math.exp(-(ph/.03)**2)
            taper=.10*max(0,1-(yy-1.0)/4.5)**2
            rr=r2+extra+prof+taper
            V.append((rr*math.cos(t),yy,rr*math.sin(t)))
    for i in range(ny-1):
        for k in range(n): F.append((i*n+k,(i+1)*n+k,(i+1)*n+(k+1)%n,i*n+(k+1)%n))
    return mesh(name,V,F,m)
handle('base',12.7,17.4,base,.03,2.45,.035,ny=300)
handle('over',1.0,14.6,grip,.09,2.05,.075,slant=.55)
def lathe(name,prof,m,n=96,ex=5):
    V=[];F=[]
    for y,w,d in prof:
        for k in range(n):
            t=2*np.pi*k/n; c,s=abs(math.cos(t)),abs(math.sin(t)); r=1/((c/w)**ex+(s/d)**ex+((c/w+s/d)/1.42)**ex)**(1/ex)
            V.append((r*math.cos(t),y,r*math.sin(t)))
    for i in range(len(prof)-1):
        for k in range(n): F.append((i*n+k,(i+1)*n+k,(i+1)*n+(k+1)%n,i*n+(k+1)%n))
    F+=[tuple(range(n))[::-1],tuple((len(prof)-1)*n+k for k in range(n))]
    return mesh(name,V,F,m)
lathe('butt',[(0,1.75,1.52),(.12,1.91,1.68),(.35,1.99,1.76),(.8,1.98,1.75),(1.15,1.87,1.64),(1.3,1.73,1.5)],cap)
lathe('collar',[(16.4,1.85,1.62),(16.54,1.95,1.72),(18.1,1.84,1.66),(18.4,1.7,1.52),(18.5,1.48,1.26)],rubber)
# —— 光：左上主光（和背景里网球的影子同向），顶上两块柔光板给漆面反光
def area(loc,size,e,sy=None,col=(1,1,1)):
    l=bpy.data.lights.new('a','AREA'); l.energy=e; l.size=size; l.color=col
    if sy: l.shape='RECTANGLE'; l.size_y=sy
    o=bpy.data.objects.new('a',l); S.collection.objects.link(o); o.location=loc
    o.rotation_euler=(Vector((0,36,0))-Vector(loc)).to_track_quat('-Z','Y').to_euler(); return o
area((-105,90,130),22,330000)
area((-60,40,110),9,52000,sy=130)
area((85,30,95),12,20000,sy=110,col=(.93,.93,1))
w=bpy.data.worlds.new('w'); S.world=w; w.use_nodes=True; w.node_tree.nodes['Background'].inputs[0].default_value=(.60,.60,.78,1); w.node_tree.nodes['Background'].inputs[1].default_value=.38
g=mesh('ground',[(-200,-200,-1.75),(200,-200,-1.75),(200,250,-1.75),(-200,250,-1.75)],[(0,1,2,3)],mat('gr','#9696C2',.9)[0]); g.is_shadow_catcher=True
c=bpy.data.cameras.new('c'); co=bpy.data.objects.new('c',c); S.collection.objects.link(co); S.camera=co
c.type='ORTHO'; c.sensor_fit='VERTICAL'; c.ortho_scale=76; dist=400; co.location=(0,34.3,dist); c.clip_end=2000
S.render.engine='CYCLES'; pr=bpy.context.preferences.addons['cycles'].preferences; pr.compute_device_type='METAL'; pr.get_devices()
for d in pr.devices: d.use=(d.type=='METAL')
S.cycles.device='GPU'; S.cycles.samples=SPP; S.cycles.use_denoising=True; S.cycles.max_bounces=6
S.render.film_transparent=True; S.view_settings.view_transform='Khronos PBR Neutral'
S.render.resolution_x=int(H*38/76); S.render.resolution_y=H; S.render.image_settings.color_mode='RGBA'
G.update(a=A,b=B,cy=CY,fw=FW); json.dump(G,open(OUT+'.json','w'))
def shot(n): S.render.filepath=OUT+'_'+n+'.png'; bpy.ops.render.render(write_still=True)
shot('ground')            # 带地面：只取影子
g.hide_render=True
shot('light')
for m_ in (paint,cap,stringM,grip,base): m_.node_tree.nodes['Principled BSDF'].inputs['Base Color'].default_value=lin(DARK)
shot('dark')
