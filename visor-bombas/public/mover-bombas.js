// Administración de bombas · mover arrastrando (solo administrador).
// Se mueven juntos: el cuerpo de la bomba (o sus piezas del modelo), la etiqueta y la zona para tocarla.
// Las posiciones se guardan en Supabase (vocatus_pump_positions) y se aplican a todos al abrir y en tiempo real.
import {surveyConnection} from './cloud-surveys.js';
import {clavePendiente} from './ficha-pendiente.js?v=20261111-fotos-v2';
import {SECTORES_INT} from './planta-integrada.js';

const $=s=>document.querySelector(s);
const TABLA='vocatus_pump_positions';
const V=()=>window.vocatus;

// ---------- Cálculos sin pantalla (se prueban) ----------
// Gira el punto (x,z) alrededor de (cx,cz) un ángulo en grados (sentido del eje Y de three.js).
export function girarPunto(x,z,cx,cz,grados){
 const a=grados*Math.PI/180,c=Math.cos(a),s=Math.sin(a),dx=x-cx,dz=z-cz;
 return [cx+dx*c+dz*s,cz-dx*s+dz*c];
}
export function limpiarPosicion(fila){
 const n=v=>v!=null&&String(v).trim()!==''&&Number.isFinite(Number(v))?Math.round(Number(v)*1000)/1000:null;
 const key=String(fila?.key||'').slice(0,300),x=n(fila?.x),z=n(fila?.z),giro=n(fila?.giro)??0;
 if(!key||x==null||z==null||Math.abs(x)>5000||Math.abs(z)>5000)return null;
 return {key,x,z,giro:((giro%360)+540)%360-180};
}
export function limpiarAlta(fila){
 const pos=limpiarPosicion(fila),nombre=String(fila?.nombre||'').trim();
 const y=fila?.y==null||String(fila.y).trim()===''?NaN:Number(fila.y);
 if(!pos||!/^alta:B[1-9]\d{0,3}$/.test(pos.key)||!nombre||nombre.length>100||!Number.isFinite(y)||Math.abs(y)>5000||!SECTORES_INT.some(s=>s.id===fila.sector))return null;
 return {...pos,nombre,sector:fila.sector,y:Math.round(y*1000)/1000};
}
const leerFila=fila=>String(fila?.key).startsWith('alta:')?limpiarAlta(fila):limpiarPosicion(fila);
// Una pieza del modelo pertenece a la bomba si su centro cae dentro de la caja y no es mucho más grande que ella.
export function piezaDentro(cajaBomba,cajaPieza,margen=.15){
 const c=[0,1,2].map(i=>(cajaPieza.min[i]+cajaPieza.max[i])/2);
 const dentro=[0,1,2].every(i=>c[i]>=cajaBomba.min[i]-margen&&c[i]<=cajaBomba.max[i]+margen);
 const grande=[0,2].some(i=>(cajaPieza.max[i]-cajaPieza.min[i])>(cajaBomba.max[i]-cajaBomba.min[i])*1.3+margen);
 return dentro&&!grande;
}

// ---------- Escena ----------
let api=null,lugares=new Map(),guardadas=new Map(),aplicadas=new Map(),cambios=new Map(),deshacer=[],activo=false,elegido=null,conexion=null,reclamadas=new WeakSet();
let alta=null,toqueAlta=null,guardando=false,listaCargada=false;

function lugarDeObjeto(o){
 for(let x=o;x;x=x.parent){
  if(x.userData?.pending)return lugarDeRef(x.userData.pending);
  if(x.userData?.tag){const ref=api.refs.find(r=>r.fichaTag===x.userData.tag);if(ref)return lugarDeRef(ref);const cuerpo=api.cuerpos[x.userData.tag];if(cuerpo&&!cuerpo.userData.hitProxy)return lugarDeCuerpo(x.userData.tag,cuerpo);}
 }
 return null;
}
function lugarDeRef(s){
 const key=clavePendiente(s);if(lugares.has(key))return lugares.get(key);
 const l={key,tipo:'ref',s,nombre:s.fichaTag||s.tagAsignado||s.nombre||'Bomba',piezas:null};lugares.set(key,l);return l;
}
function lugarDeCuerpo(tag,cuerpo){
 const key='cuerpo:'+tag;if(lugares.has(key))return lugares.get(key);
 const l={key,tipo:'cuerpo',cuerpo,nombre:tag};lugares.set(key,l);return l;
}
const T=()=>api.THREE;
function cajaMundoDeRef(s){const {THREE,g}=api;g.updateMatrixWorld(true);return new THREE.Box3(new THREE.Vector3(...s.min),new THREE.Vector3(...s.max)).applyMatrix4(g.matrixWorld);}
function centroMundo(l){
 const THREE=T();
 if(l.s?.agregada)return l.s.hit.getWorldPosition(new THREE.Vector3());
 if(l.tipo==='cuerpo'){l.cuerpo.updateMatrixWorld(true);return new THREE.Box3().setFromObject(l.cuerpo).getCenter(new THREE.Vector3());}
 return cajaMundoDeRef(l.s).getCenter(new THREE.Vector3());
}
// Piezas visibles de una bomba sin ficha completa: las del modelo y de las bombas de campo dentro de su caja.
// Las cajas de todas las piezas se calculan una sola vez (el modelo es grande).
let indicePiezas=null;
function piezasDelModelo(){
 if(indicePiezas)return indicePiezas;
 const THREE=T(),raices=[api.g,api.escena,api.campo].filter(Boolean).filter((r,i,arr)=>!arr.some((o,j)=>j<i&&isAncestor(o,r)));
 indicePiezas=[];for(const raiz of raices)raiz.updateMatrixWorld(true);
 for(const raiz of raices)raiz.traverse(o=>{
  if(!o.isMesh||o.userData.hitProxy)return;
  for(let actual=o;actual;actual=actual.parent)if(actual.userData.pending?.agregada)return;
  const k=new THREE.Box3().setFromObject(o);if(!k.isEmpty())indicePiezas.push({o,caja:{min:k.min.toArray(),max:k.max.toArray()}});
 });
 return indicePiezas;
}
function piezasDeRef(l){
 if(l.piezas)return l.piezas;
 const caja=cajaMundoDeRef(l.s),cb={min:caja.min.toArray(),max:caja.max.toArray()},out=[];
 for(const {o,caja:k} of piezasDelModelo())if(!reclamadas.has(o)&&piezaDentro(cb,k)){out.push(o);reclamadas.add(o);}
 // Si una pieza y su padre entran los dos, se mueve solo el padre.
 l.piezas=out.filter(o=>!out.some(p=>p!==o&&isAncestor(p,o)));return l.piezas;
}
function isAncestor(a,b){for(let x=b.parent;x;x=x.parent)if(x===a)return true;return false;}
// Mueve un objeto en el mundo aunque su padre tenga otra posición o escala.
function moverMundo(o,dx,dz){
 const THREE=T(),p=o.getWorldPosition(new THREE.Vector3());p.x+=dx;p.z+=dz;o.parent.updateMatrixWorld(true);o.position.copy(o.parent.worldToLocal(p));o.updateMatrixWorld(true);
}
function girarMundo(o,cx,cz,grados){
 const THREE=T(),p=o.getWorldPosition(new THREE.Vector3()),[x,z]=girarPunto(p.x,p.z,cx,cz,grados);p.x=x;p.z=z;
 const q=o.getWorldQuaternion(new THREE.Quaternion()),r=new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0,1,0),grados*Math.PI/180);
 const qp=o.parent.getWorldQuaternion(new THREE.Quaternion()).invert();
 o.parent.updateMatrixWorld(true);o.position.copy(o.parent.worldToLocal(p));o.quaternion.copy(qp.multiply(r.multiply(q)));o.updateMatrixWorld(true);
}
function moverLugar(l,dx,dz){
 if(!dx&&!dz)return;
 if(l.tipo==='cuerpo'){moverMundo(l.cuerpo,dx,dz);return;}
 const {THREE,g}=api,s=l.s;
 if(s.agregada){
  moverMundo(s.hit,dx,dz);
  s.min=centroMundo(l).toArray();s.max=[...s.min];
  return;
 }
 for(const o of piezasDeRef(l))moverMundo(o,dx,dz);
 if(s.hit)moverMundo(s.hit,dx,dz);if(s.anclaEtiqueta)moverMundo(s.anclaEtiqueta,dx,dz);
 // La caja (s.min/max) está en coordenadas del grupo del modelo.
 g.updateMatrixWorld(true);const c=centroMundo(l),a=g.worldToLocal(c.clone()),b=g.worldToLocal(c.clone().add(new THREE.Vector3(dx,0,dz)));
 const ddx=b.x-a.x,ddz=b.z-a.z;s.min=[s.min[0]+ddx,s.min[1],s.min[2]+ddz];s.max=[s.max[0]+ddx,s.max[1],s.max[2]+ddz];
}
function girarLugar(l,grados){
 if(!grados)return;const c=centroMundo(l);
 if(l.tipo==='cuerpo'){girarMundo(l.cuerpo,c.x,c.z,grados);return;}
 if(l.s.agregada){girarMundo(l.s.hit,c.x,c.z,grados);return;}
 for(const o of piezasDeRef(l))girarMundo(o,c.x,c.z,grados);
}
// Lleva un lugar a la posición guardada (centro x,z en el mundo y giro respecto del original).
function aplicarGuardada(pos){
 if(pos.nombre)V()?.agregarAlPlano(pos);
 const l=buscarLugar(pos.key);if(!l)return;
 const antes=aplicadas.get(pos.key)?.giro||0;girarLugar(l,pos.giro-antes);
 const c=centroMundo(l);moverLugar(l,pos.x-c.x,pos.z-c.z);aplicadas.set(pos.key,{giro:pos.giro});
}
function buscarLugar(key){
 if(lugares.has(key))return lugares.get(key);
 if(key.startsWith('cuerpo:')){const tag=key.slice(7),c=api.cuerpos[tag];if(c&&!c.userData.hitProxy)return lugarDeCuerpo(tag,c);const ref=api.refs.find(r=>r.fichaTag===tag);return ref?lugarDeRef(ref):null;}
 const ref=api.refs.find(r=>clavePendiente(r)===key);return ref?lugarDeRef(ref):null;
}

// ---------- Arrastrar ----------
let arrastre=null;
function rayoAlPiso(e,y){
 const {THREE,camera,renderer,raycaster}=api,r=renderer.domElement.getBoundingClientRect();
 raycaster.setFromCamera(new THREE.Vector2((e.clientX-r.left)/r.width*2-1,-(e.clientY-r.top)/r.height*2+1),camera);
 return raycaster.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0,1,0),-y),new THREE.Vector3());
}
function alPresionar(e){
 if(!activo||guardando||arrastre||toqueAlta||!V()?.planoEditable||e.button>0)return;
 if(alta){
  toqueAlta={id:e.pointerId,x:e.clientX,y:e.clientY};
  e.preventDefault();e.stopImmediatePropagation();
  try{api.renderer.domElement.setPointerCapture(e.pointerId);}catch{}
  return;
 }
 const {THREE,camera,renderer,raycaster,pickables}=api,r=renderer.domElement.getBoundingClientRect();
 raycaster.setFromCamera(new THREE.Vector2((e.clientX-r.left)/r.width*2-1,-(e.clientY-r.top)/r.height*2+1),camera);
 const hit=raycaster.intersectObjects(pickables,true).find(h=>{for(let o=h.object;o;o=o.parent)if(!o.visible)return false;return true;});
 const l=hit&&lugarDeObjeto(hit.object);if(!l)return;
 e.stopImmediatePropagation();e.preventDefault();
 const piso=hit.point.y,inicio=rayoAlPiso(e,piso);if(!inicio)return;
 elegir(l);arrastre={l,piso,ultimo:inicio,total:[0,0],id:e.pointerId};api.controls.enabled=false;
 try{renderer.domElement.setPointerCapture(e.pointerId);}catch{}
}
function alMover(e){
 if(toqueAlta?.id===e.pointerId){e.stopImmediatePropagation();return;}
 if(!arrastre||e.pointerId!==arrastre.id)return;
 e.stopImmediatePropagation();const p=rayoAlPiso(e,arrastre.piso);if(!p)return;
 const dx=p.x-arrastre.ultimo.x,dz=p.z-arrastre.ultimo.z;moverLugar(arrastre.l,dx,dz);arrastre.total[0]+=dx;arrastre.total[1]+=dz;arrastre.ultimo=p;
}
function alSoltar(e){
 if(toqueAlta?.id===e.pointerId){
  const toque=toqueAlta;toqueAlta=null;e.stopImmediatePropagation();
  if(e.type==='pointerup'&&Math.hypot(e.clientX-toque.x,e.clientY-toque.y)<8)crearEnPlano(e);
  return;
 }
 if(!arrastre||e.pointerId!==arrastre.id)return;
 e.stopImmediatePropagation();const {l,total}=arrastre;arrastre=null;api.controls.enabled=true;
 if(e.type==='pointerup'&&Math.hypot(...total)>.01){deshacer.push({l,dx:total[0],dz:total[1],giro:0});anotar(l);}
 else moverLugar(l,-total[0],-total[1]);
}
function elegir(l){elegido=l;pintarBarra();}
function anotar(l){const c=centroMundo(l);cambios.set(l.key,{key:l.key,x:c.x,z:c.z,giro:(aplicadas.get(l.key)?.giro||0)});pintarBarra();}
function girarElegido(grados){
 if(!elegido||guardando||!V()?.planoEditable)return;girarLugar(elegido,grados);const giro=(aplicadas.get(elegido.key)?.giro||0)+grados;aplicadas.set(elegido.key,{giro});
 deshacer.push({l:elegido,dx:0,dz:0,giro:grados});anotar(elegido);
}
function deshacerUltimo(){
 const u=deshacer.pop();if(!u)return;
 if(u.giro){girarLugar(u.l,-u.giro);aplicadas.set(u.l.key,{giro:(aplicadas.get(u.l.key)?.giro||0)-u.giro});}
 moverLugar(u.l,-u.dx,-u.dz);
 if(!deshacer.some(d=>d.l===u.l))cambios.delete(u.l.key);else anotar(u.l);
 pintarBarra();
}
async function guardar(){
 if(!activo||guardando||!conexion)return;
 const filas=[...cambios.values()].map(f=>leerFila({...guardadas.get(f.key),...f}));
 if(!filas.length)return;
 if(filas.some(f=>!f)){aviso('Hay posiciones fuera de los límites del plano.');return;}
 guardando=true;pintarBarra();
 try{
  const audit={updated_at:new Date().toISOString(),updated_by:conexion.userId};
  const tieneAltas=filas.some(f=>f.nombre);
  const r=await conexion.client.from(TABLA).upsert(filas.map(f=>({
   ...(tieneAltas?{nombre:null,sector:null,y:null}:{}),...f,...audit
  })),{onConflict:'key'});
  if(r.error)throw r.error;
  for(const f of filas)guardadas.set(f.key,f);cambios.clear();deshacer=[];aviso(`Posiciones guardadas (${filas.length}). Todos las ven al abrir el visor.`);
 }catch(e){aviso(/vocatus_pump_positions|PGRST20[25]|does not exist/i.test(e?.message||'')?'Falta preparar la base: corré el SQL «posiciones de bombas».':/row-level|42501|permission/i.test(e?.message||'')?'Solo un administrador puede mover bombas.':e.message||'No se pudo guardar.');}
 finally{guardando=false;pintarBarra();}
}
async function crearEnPlano(e){
 if(!alta||guardando||!conexion)return;
 const y=api.g.getWorldPosition(new (T().Vector3)()).y;
 const p=rayoAlPiso(e,y);
 const fila=p&&limpiarAlta({...alta,x:p.x,y:p.y,z:p.z,giro:0});
 if(!fila){aviso('Elegí otro punto dentro del plano.');return;}
 guardando=true;pintarBarra();
 try{
  const {error}=await conexion.client.from(TABLA).insert({...fila,updated_by:conexion.userId});
  if(error)throw error;
  guardadas.set(fila.key,fila);aplicarGuardada(fila);
  alta=null;
  elegido=buscarLugar(fila.key);
  aviso(fila.key.slice(5)+' agregada al plano.');
 }catch(error){
  const duplicada=error.code==='23505';
  aviso(duplicada?'Ese TAG ya existe. Elegí otro.':error.code==='42703'||error.code==='PGRST204'?'Falta aplicar la migración de altas de bombas.':error.message||'No se pudo guardar la bomba.');
  if(duplicada){alta=null;abrirAlta();}
 }finally{guardando=false;pintarBarra();}
}
function aviso(t){
 const el=activo?$('#mover-mensaje'):$('#mejora-aviso');
 if(!el)return;
 el.textContent=t;el.hidden=false;
 clearTimeout(aviso.t);aviso.t=setTimeout(()=>el.hidden=true,6500);
}

// ---------- Botones ----------
function pintarBarra(){
 const b=$('#mover-barra');if(!b)return;b.hidden=!activo;
 document.body.classList.toggle('ubicando-bomba',activo&&!!alta);
 $('#mover-nombre').textContent=alta?'Tocá el plano para ubicar y guardar '+alta.key.slice(5):elegido?'Seleccionada · '+elegido.nombre:'Arrastrá una bomba para moverla o agregá una nueva.';
 for(const control of b.querySelectorAll('[data-ajustar]'))control.disabled=guardando||!elegido||!!alta;
 $('#mover-deshacer').disabled=guardando||!deshacer.length;
 $('#mover-agregar').disabled=guardando||!listaCargada;
 $('#mover-agregar').textContent=alta?'Cancelar ubicación':'Agregar bomba';
 $('#mover-salir').disabled=guardando;
 $('#mover-guardar').textContent=guardando?'Guardando…':cambios.size?`Guardar (${cambios.size})`:'Guardar movimientos';
 $('#mover-guardar').disabled=guardando||!cambios.size;
}
function salir(){
 if(guardando)return;
 if(cambios.size&&!confirm('Hay cambios sin guardar. ¿Salir igual? Se van a deshacer.'))return;
 while(deshacer.length)deshacerUltimo();activo=false;elegido=null;alta=null;toqueAlta=null;
 if(arrastre){
  moverLugar(arrastre.l,-arrastre.total[0],-arrastre.total[1]);
  api.controls.enabled=true;arrastre=null;
 }
 document.body.classList.remove('moviendo-bombas');pintarBarra();$('#mover-activar')?.setAttribute('aria-pressed','false');
}
function abrirAlta(){
 if(!activo||!V()?.planoEditable||!listaCargada)return;
 const form=$('#mover-alta-form'),area=V()?.area;
 if(SECTORES_INT.some(s=>s.id===area))form.elements.sector.value=area;
 $('#mover-alta').showModal();
}
function montarBotones(){
 if($('#mover-activar')||!$('#viewport'))return!!$('#mover-activar');
 const b=document.createElement('button');b.type='button';b.id='mover-activar';b.className='mover-activar';b.setAttribute('aria-pressed','false');
 b.textContent='Editar bombas del plano';
 b.onclick=()=>{
  if(activo){salir();return;}
  if(!api||!V()?.planoEditable){aviso('Abrí la vista de planta y esperá a que cargue el plano 3D.');return;}
  activo=true;document.body.classList.add('moviendo-bombas');b.setAttribute('aria-pressed','true');pintarBarra();
 };
 const herramientas=$('#tel-herramientas');
 if(herramientas)herramientas.prepend(b);
 else $('#viewport').before(b);
 document.body.insertAdjacentHTML('beforeend',`
 <section id="mover-barra" class="mover-barra" aria-label="Editor de bombas" hidden>
 <div class="mover-cabeza"><strong>Editar bombas del plano</strong><span id="mover-nombre" role="status"></span></div>
 <span id="mover-mensaje" role="status" hidden></span>
 <div class="mover-acciones">
 <button type="button" class="mini-boton" data-ajustar id="mover-izq" aria-label="Girar a la izquierda 15 grados">↶ 15°</button>
 <button type="button" class="mini-boton" data-ajustar id="mover-der" aria-label="Girar a la derecha 15 grados">↷ 15°</button>
 <button type="button" class="mini-boton" id="mover-deshacer">Deshacer</button>
 <button type="button" class="mini-boton" id="mover-agregar">Agregar bomba</button>
 <button type="button" class="mini-boton mover-guardar" id="mover-guardar">Guardar movimientos</button>
 <button type="button" class="mini-boton" id="mover-salir">Cerrar</button></div></section>
 <dialog id="mover-alta" aria-labelledby="mover-alta-titulo"><form id="mover-alta-form">
 <h2 id="mover-alta-titulo">Agregar bomba al plano</h2>
 <label>TAG <input name="tag" required maxlength="5" pattern="[Bb][1-9][0-9]{0,3}" placeholder="B91" autocapitalize="characters"></label>
 <label>Nombre <input name="nombre" required maxlength="100"></label>
 <label>Sector <select name="sector" required><option value="">Seleccioná un sector</option>${SECTORES_INT.map(s=>`<option value="${s.id}">${s.nombre}</option>`).join('')}</select></label>
 <p id="mover-alta-error" role="alert" hidden></p>
 <div class="mover-acciones"><button type="button" id="mover-alta-cancelar">Cancelar</button><button type="submit">Elegir ubicación en el plano</button></div>
 </form></dialog>`);
 $('#mover-izq').onclick=()=>girarElegido(15);$('#mover-der').onclick=()=>girarElegido(-15);
 $('#mover-deshacer').onclick=deshacerUltimo;$('#mover-guardar').onclick=guardar;$('#mover-salir').onclick=salir;
 $('#mover-agregar').onclick=()=>{if(alta){alta=null;pintarBarra();}else abrirAlta();};
 $('#mover-alta-cancelar').onclick=()=>$('#mover-alta').close();
 $('#mover-alta-form').onsubmit=e=>{
  e.preventDefault();
  const f=e.currentTarget.elements,tag=f.tag.value.toUpperCase(),nombre=f.nombre.value.trim(),sector=f.sector.value;
  const msg=$('#mover-alta-error'),key='alta:'+tag;
  const ocupada=guardadas.has(key)||V().reportEquipment.some(p=>p.tag===tag)||api.refs.some(r=>r.tagAsignado===tag);
  if(ocupada||!nombre){msg.hidden=false;msg.textContent=ocupada?'Ese TAG ya existe.':'Completá el nombre de la bomba.';return;}
  msg.hidden=true;
  alta={key,nombre,sector};elegido=null;
  V().chooseArea('sector:'+sector);
  $('#mover-alta').close();pintarBarra();
 };
 return true;
}

// ---------- Inicio ----------
async function cargarGuardadas(){
 try{conexion=await surveyConnection();if(!conexion)return;
  const canal=conexion.client.channel?.('vocatus-posiciones');
  canal?.on('postgres_changes',{event:'*',schema:'public',table:TABLA},p=>{
   const pos=leerFila(p.new);
   if(!pos||cambios.has(pos.key)||arrastre?.l.key===pos.key)return;
   guardadas.set(pos.key,pos);
   if(api&&(pos.nombre||!api.campoPendiente))aplicarGuardada(pos);
  }).subscribe();
  const r=await conexion.client.from(TABLA).select('*');if(r.error)return;
  for(const f of r.data||[]){const p=leerFila(f);if(p&&!guardadas.has(p.key))guardadas.set(p.key,p);}
  listaCargada=true;pintarBarra();
 }catch{}
}
function aplicarTodas(){
 const escena=V()?.mover3D;
 if(!escena)return;
 if(api?.g!==escena.g){
  if(activo){activo=false;elegido=null;alta=null;toqueAlta=null;arrastre=null;cambios.clear();deshacer=[];document.body.classList.remove('moviendo-bombas');$('#mover-activar')?.setAttribute('aria-pressed','false');pintarBarra();}
  lugares.clear();aplicadas.clear();indicePiezas=null;reclamadas=new WeakSet();
 }
 api=escena;
 for(const pos of guardadas.values())if(!aplicadas.has(pos.key)&&!cambios.has(pos.key)){
  if(escena.campoPendiente&&!pos.nombre)continue;
  try{aplicarGuardada(pos);}catch(e){console.warn('Posición',pos.key,e);}
 }
}
export function iniciarMoverBombas({admin=false}={}){
 if(typeof document==='undefined')return;
 document.addEventListener('vocatus:plano-listo',aplicarTodas);
 document.addEventListener('vocatus:campo-listo',()=>{indicePiezas=null;aplicarTodas();});
 cargarGuardadas().then(aplicarTodas);
 if(!admin)return;
 let canvas=null;
 const enganchar=()=>{
  montarBotones();
  const c=V()?.mover3D?.renderer?.domElement;
  if(!c||c===canvas)return;
  canvas=c;
  c.addEventListener('pointerdown',alPresionar,true);c.addEventListener('pointermove',alMover,true);
  c.addEventListener('pointerup',alSoltar,true);c.addEventListener('pointercancel',alSoltar,true);
 };
 document.addEventListener('vocatus:plano-listo',enganchar);
 enganchar();
}
