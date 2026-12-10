import {
  collection,
  doc,
  getDocs,
  getDoc,
  addDoc,
  updateDoc,
  deleteDoc,
  setDoc,
  query,
  where,
  orderBy,
  serverTimestamp,
  onSnapshot,
  writeBatch,
} from 'firebase/firestore';
import { db } from './firebase';

// --- PARTES ---
export const getPartes = async () => {
  const snap = await getDocs(query(collection(db, 'partes'), orderBy('nombre')));
  return snap.docs.map(d => ({ id: d.id, ...d.data() }));
};

export const getParte = async (id) => {
  const snap = await getDoc(doc(db, 'partes', id));
  return snap.exists() ? { id: snap.id, ...snap.data() } : null;
};

export const addParte = async (data) => {
  const { existenciaActual, ...resto } = data;
  return addDoc(collection(db, 'partes'), {
    estadoRevision: 'pendiente',
    ...resto,
    existencia: existenciaActual ?? data.existencia ?? 0,
    creadoEn: new Date().toISOString(),
    actualizadoEn: new Date().toISOString(),
  });
};

// Revisión de refacciones: 'pendiente' (default, también para las que no tienen el campo) | 'revisada'.
// No toca actualizadoEn/actualizadoPor: revisar una pieza no es editar su ficha.
//
// Revisión por pieza: revisionPiezas = [{ revisada, revisadaPor, revisadaEn }], una entrada por pieza
// en existencia. estadoRevision sigue siendo el resumen ('revisada' solo si TODAS lo están), así
// listas, filtros y estadísticas funcionan igual. Las partes sin el arreglo heredan su estado global.
const PIEZA_PENDIENTE = { revisada: false, revisadaPor: null, revisadaEn: null };

const existenciaDe = (d) => d?.existencia ?? d?.existenciaActual ?? 0;

export const normalizarPiezas = (parte, existencia) => {
  const n = Math.max(0, Number(existencia ?? existenciaDe(parte)) || 0);
  const base = Array.isArray(parte?.revisionPiezas) ? parte.revisionPiezas : null;
  const heredada = parte?.estadoRevision === 'revisada'
    ? { revisada: true, revisadaPor: parte.revisadaPor ?? null, revisadaEn: parte.revisadaEn ?? null }
    : PIEZA_PENDIENTE;
  return Array.from({ length: n }, (_, i) => (base ? (base[i] ?? PIEZA_PENDIENTE) : heredada));
};

// Campos de resumen a partir del arreglo de piezas.
const resumenPiezas = (piezas, perfil) => {
  const todas = piezas.length > 0 && piezas.every(p => p.revisada);
  return todas
    ? {
        revisionPiezas: piezas,
        estadoRevision: 'revisada',
        revisadaPor: perfil?.nombre || perfil?.email || 'Sistema',
        revisadaEn: new Date().toISOString(),
      }
    : { revisionPiezas: piezas, estadoRevision: 'pendiente', revisadaPor: null, revisadaEn: null };
};

// Ajusta revisionPiezas cuando cambia la existencia (entrada, salida o edición).
// Las piezas que salen se quitan del final; las que entran llegan pendientes.
const ajusteRevisionPorExistencia = (d, nuevaExistencia) => {
  if (!Array.isArray(d.revisionPiezas)) return {};
  const piezas = normalizarPiezas(d, nuevaExistencia);
  if (piezas.length === 0) return { revisionPiezas: [] };
  const todas = piezas.every(p => p.revisada);
  if (todas === (d.estadoRevision === 'revisada')) return { revisionPiezas: piezas };
  return todas
    ? { revisionPiezas: piezas, estadoRevision: 'revisada' }
    : { revisionPiezas: piezas, estadoRevision: 'pendiente', revisadaPor: null, revisadaEn: null };
};

export const marcarRevisionParte = async (id, revisada, perfil) => {
  const cambios = revisada
    ? {
        estadoRevision: 'revisada',
        revisadaPor: perfil?.nombre || perfil?.email || 'Sistema',
        revisadaEn: new Date().toISOString(),
      }
    : { estadoRevision: 'pendiente', revisadaPor: null, revisadaEn: null };
  // Si ya lleva revisión por pieza, marcar todas igual para que no se contradigan.
  const snap = await getDoc(doc(db, 'partes', id));
  if (snap.exists() && Array.isArray(snap.data().revisionPiezas)) {
    const pieza = revisada
      ? { revisada: true, revisadaPor: cambios.revisadaPor, revisadaEn: cambios.revisadaEn }
      : PIEZA_PENDIENTE;
    cambios.revisionPiezas = normalizarPiezas(snap.data()).map(() => pieza);
  }
  await updateDoc(doc(db, 'partes', id), cambios);
  return cambios;
};

// Marca una sola pieza (índice 0..existencia-1) como revisada o pendiente.
export const marcarRevisionPiezaParte = async (id, indice, revisada, perfil) => {
  const snap = await getDoc(doc(db, 'partes', id));
  if (!snap.exists()) throw new Error('Parte no encontrada');
  const piezas = normalizarPiezas(snap.data());
  if (indice < 0 || indice >= piezas.length) throw new Error('Pieza fuera de rango');
  piezas[indice] = revisada
    ? { revisada: true, revisadaPor: perfil?.nombre || perfil?.email || 'Sistema', revisadaEn: new Date().toISOString() }
    : PIEZA_PENDIENTE;
  const cambios = resumenPiezas(piezas, perfil);
  await updateDoc(doc(db, 'partes', id), cambios);
  return cambios;
};

export const updateParte = async (id, data) => {
  let ajuste = {};
  if (data.existencia !== undefined) {
    const snap = await getDoc(doc(db, 'partes', id));
    if (snap.exists()) ajuste = ajusteRevisionPorExistencia(snap.data(), data.existencia);
  }
  await updateDoc(doc(db, 'partes', id), { ...data, ...ajuste, actualizadoEn: new Date().toISOString() });
  if (data.existencia !== undefined) await limpiarPiezasSobrantes(id, data.existencia);
};

export const deleteParte = async (id) => {
  await limpiarPiezasSobrantes(id, 0);
  return deleteDoc(doc(db, 'partes', id));
};

// --- FOTO Y COMENTARIO POR PIEZA ---
// Colección aparte 'piezasParte' (id `${parteId}_${indice}`), no dentro del documento de la parte:
// las fotos van en base64 y meterlas en 'partes' haría pesada la lista (y podría pasar de 1 MB).
const piezaDocId = (parteId, indice) => `${parteId}_${indice}`;

export const getPiezasParte = async (parteId) => {
  const snap = await getDocs(query(collection(db, 'piezasParte'), where('parteId', '==', parteId)));
  const porIndice = {};
  snap.docs.forEach(d => { const x = d.data(); porIndice[x.indice] = x; });
  return porIndice;
};

export const guardarPiezaParte = async (parteId, indice, { foto, comentario }, perfil) => {
  const datos = {
    parteId,
    indice,
    foto: foto || null,
    comentario: comentario?.trim() || null,
    actualizadoPor: perfil?.nombre || perfil?.email || 'Sistema',
    actualizadoEn: new Date().toISOString(),
  };
  await setDoc(doc(db, 'piezasParte', piezaDocId(parteId, indice)), datos);
  return datos;
};

// Borra foto/comentario de las piezas que ya no existen (índice >= existencia).
const limpiarPiezasSobrantes = async (parteId, existencia) => {
  try {
    const snap = await getDocs(query(collection(db, 'piezasParte'), where('parteId', '==', parteId)));
    const sobran = snap.docs.filter(d => (d.data().indice ?? 0) >= existencia);
    if (sobran.length === 0) return;
    const batch = writeBatch(db);
    sobran.forEach(d => batch.delete(d.ref));
    await batch.commit();
  } catch {}
};

export const suscribirPartes = (callback) => {
  return onSnapshot(collection(db, 'partes'), snap => {
    const data = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    data.sort((a, b) => (a.nombre || '').localeCompare(b.nombre || '', 'es'));
    callback(data);
  });
};

// --- MOVIMIENTOS ---
export const getMovimientos = async () => {
  const snap = await getDocs(query(collection(db, 'movimientos'), orderBy('creadoEn', 'desc')));
  return snap.docs.map(d => ({ id: d.id, ...d.data() }));
};

export const addMovimiento = async (data) => {
  return addDoc(collection(db, 'movimientos'), { ...data, creadoEn: new Date().toISOString() });
};

export const suscribirMovimientos = (callback) => {
  return onSnapshot(collection(db, 'movimientos'), async snap => {
    const data = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    const toMs = v => v?.toMillis?.() ?? (v ? new Date(v).getTime() : 0);
    data.sort((a, b) => toMs(b.creadoEn) - toMs(a.creadoEn));

    // Para movimientos sin nombre de parte, buscarlo por parteId
    const sinNombre = data.filter(m => !m.nombreParte && !m.nombre && m.parteId);
    if (sinNombre.length > 0) {
      const ids = [...new Set(sinNombre.map(m => m.parteId))];
      const parteSnaps = await Promise.all(ids.map(id => getDoc(doc(db, 'partes', id))));
      const parteMap = {};
      parteSnaps.forEach(s => { if (s.exists()) parteMap[s.id] = s.data(); });
      data.forEach(m => {
        if (!m.nombreParte && !m.nombre && m.parteId && parteMap[m.parteId]) {
          const p = parteMap[m.parteId];
          m.nombreParte = p.nombre || '';
          if (!m.codigoParte && !m.codigo) m.codigoParte = p.codigo || null;
          if (!m.fabricante) m.fabricante = p.fabricante || null;
          if (!m.ubicacion) m.ubicacion = p.ubicacion || null;
        }
      });
    }

    callback(data);
  });
};

export const registrarMovimiento = async (parteId, tipo, cantidad, nota, perfil) => {
  const parteSnap = await getDoc(doc(db, 'partes', parteId));
  if (!parteSnap.exists()) throw new Error('Parte no encontrada');
  const d = parteSnap.data();
  const existenciaActual = d.existencia ?? d.existenciaActual ?? 0;
  const nuevaExistencia = tipo === 'entrada'
    ? existenciaActual + cantidad
    : Math.max(0, existenciaActual - cantidad);

  await updateDoc(doc(db, 'partes', parteId), {
    existencia: nuevaExistencia,
    ...ajusteRevisionPorExistencia(d, nuevaExistencia),
    actualizadoEn: new Date().toISOString(),
    ...(perfil ? { actualizadoPor: { nombre: perfil.nombre, email: perfil.email, uid: perfil.id } } : {}),
  });

  await addDoc(collection(db, 'movimientos'), {
    parteId,
    nombreParte: d.nombre || '',
    codigoParte: d.codigo || null,
    fabricante: d.fabricante || null,
    ubicacion: d.ubicacion || null,
    tipo,
    cantidad,
    nota: nota?.trim() || null,
    existenciaAnterior: existenciaActual,
    existenciaNueva: nuevaExistencia,
    usuario: perfil?.nombre || perfil?.email || 'Sistema',
    creadoEn: new Date().toISOString(),
  });

  if (nuevaExistencia < existenciaActual) await limpiarPiezasSobrantes(parteId, nuevaExistencia);
  return nuevaExistencia;
};

// --- ACONDICIONAMIENTO ---
export const getAcondicionamientos = async () => {
  const snap = await getDocs(collection(db, 'acondicionamientos'));
  const data = snap.docs.map(d => ({ id: d.id, ...d.data() }));
  data.sort((a, b) => {
    const ta = a.creadoEn ? new Date(a.creadoEn?.toDate?.() ?? a.creadoEn).getTime() : 0;
    const tb = b.creadoEn ? new Date(b.creadoEn?.toDate?.() ?? b.creadoEn).getTime() : 0;
    return tb - ta;
  });
  return data;
};

export const getAcondicionamiento = async (id) => {
  const snap = await getDoc(doc(db, 'acondicionamientos', id));
  if (snap.exists()) return { id: snap.id, ...snap.data() };
  // Compatibilidad con documentos que quedaron en la colección antigua (singular)
  const snapLegacy = await getDoc(doc(db, 'acondicionamiento', id));
  return snapLegacy.exists() ? { id: snapLegacy.id, ...snapLegacy.data() } : null;
};

export const addAcondicionamiento = async (data) => {
  return addDoc(collection(db, 'acondicionamientos'), {
    ...data,
    estado: 'pendiente',
    creadoEn: new Date().toISOString(),
    actualizadoEn: new Date().toISOString(),
    completadoEn: null,
  });
};

export const updateAcondicionamiento = async (id, data) => {
  const payload = { ...data, actualizadoEn: new Date().toISOString() };
  const ref = doc(db, 'acondicionamientos', id);
  const snap = await getDoc(ref);
  if (snap.exists()) return updateDoc(ref, payload);
  // Compatibilidad con documentos que quedaron en la colección antigua (singular)
  return updateDoc(doc(db, 'acondicionamiento', id), payload);
};

const sortAcond = (data) => {
  data.sort((a, b) => {
    const toMs = v => v?.toMillis?.() ?? (v ? new Date(v).getTime() : 0);
    return toMs(b.creadoEn ?? b.fechaInicio ?? b.fecha) - toMs(a.creadoEn ?? a.fechaInicio ?? a.fecha);
  });
  return data;
};

export const suscribirAcondicionamientos = (callback) => {
  const state = { singular: [], plural: [] };
  const emit = () => {
    const ids = new Set();
    const merged = [...state.singular, ...state.plural].filter(d => {
      if (ids.has(d.id)) return false;
      ids.add(d.id);
      return true;
    });
    callback(sortAcond(merged));
  };

  const unsub1 = onSnapshot(collection(db, 'acondicionamiento'), snap => {
    state.singular = snap.docs.map(d => ({ id: d.id, _col: 'acondicionamiento', ...d.data() }));
    emit();
  }, () => {});

  const unsub2 = onSnapshot(collection(db, 'acondicionamientos'), snap => {
    state.plural = snap.docs.map(d => ({ id: d.id, _col: 'acondicionamientos', ...d.data() }));
    emit();
  }, () => {});

  return () => { unsub1(); unsub2(); };
};

// --- PROGRESO ---
export const getProgreso = async (acondicionamientoId) => {
  const snap = await getDocs(
    query(collection(db, 'progreso'), where('acondicionamientoId', '==', acondicionamientoId))
  );
  const data = snap.docs.map(d => ({ id: d.id, ...d.data() }));
  data.sort((a, b) => {
    const ta = a.creadoEn ? new Date(a.creadoEn?.toDate?.() ?? a.creadoEn).getTime() : 0;
    const tb = b.creadoEn ? new Date(b.creadoEn?.toDate?.() ?? b.creadoEn).getTime() : 0;
    return tb - ta;
  });
  return data;
};

export const addProgreso = async (data) => {
  return addDoc(collection(db, 'progreso'), { ...data, creadoEn: new Date().toISOString() });
};

// --- UBICACIONES ---
export const getUbicaciones = async () => {
  const snap = await getDocs(collection(db, 'ubicaciones'));
  return snap.docs.map(d => ({ id: d.id, ...d.data() }));
};

export const addUbicacion = async (nombre) => {
  return addDoc(collection(db, 'ubicaciones'), { nombre, creadoEn: new Date().toISOString() });
};

export const deleteUbicacion = async (id) => {
  return deleteDoc(doc(db, 'ubicaciones', id));
};

export const getPartesPorUbicacion = async (ubicacion) => {
  const snap = await getDocs(query(collection(db, 'partes'), where('ubicacion', '==', ubicacion)));
  return snap.docs.map(d => ({ id: d.id, ...d.data() }));
};

// --- FABRICANTES ---
const FAB_DOC = () => doc(db, 'config', 'fabricantes');
const FABRICANTES_DEFAULT = ['MINDRAY', 'SNIBE', 'ORTHO', 'LIFOTRONIC', 'BIOMERIEUX', 'HORIBA', 'SIEMENS', 'BECKMAN', 'FUJIFILM'];

export const getFabricantes = async () => {
  const snap = await getDoc(FAB_DOC());
  if (snap.exists()) return snap.data().lista || FABRICANTES_DEFAULT;
  await updateDoc(FAB_DOC(), { lista: FABRICANTES_DEFAULT }).catch(() =>
    addDoc(collection(db, 'config'), { lista: FABRICANTES_DEFAULT })
  );
  return FABRICANTES_DEFAULT;
};

export const suscribirFabricantes = (callback) => {
  return onSnapshot(FAB_DOC(), snap => {
    callback(snap.exists() ? (snap.data().lista || FABRICANTES_DEFAULT) : FABRICANTES_DEFAULT);
  }, () => callback(FABRICANTES_DEFAULT));
};

export const addFabricante = async (nombre) => {
  const actual = await getFabricantes();
  const nuevo = nombre.trim().toUpperCase();
  if (actual.includes(nuevo)) return actual;
  const nueva = [...actual, nuevo].sort();
  const ref = FAB_DOC();
  const snap = await getDoc(ref);
  if (snap.exists()) {
    await updateDoc(ref, { lista: nueva });
  } else {
    const { setDoc } = await import('firebase/firestore');
    await setDoc(ref, { lista: nueva });
  }
  return nueva;
};

export const deleteMovimiento = async (id) => {
  return deleteDoc(doc(db, 'movimientos', id));
};

// --- CAJUELA CONFIG (foto por cajuela) ---
export const suscribirCajuelaConfig = (cajuelaId, callback) => {
  return onSnapshot(doc(db, 'cajuelaConfig', cajuelaId), snap => {
    callback(snap.exists() ? snap.data() : {});
  });
};

export const updateCajuelaConfig = async (cajuelaId, data) => {
  return setDoc(doc(db, 'cajuelaConfig', cajuelaId), data, { merge: true });
};

// --- CAJUELAS ---
export const CAJUELAS_LISTA = [
  { id: 'mindray',      nombre: 'MINDRAY BOLSA' },
  { id: 'mindray-caja', nombre: 'MINDRAY CAJA' },
  { id: 'maglumi-x3',   nombre: 'MAGLUMI X3' },
  { id: 'maglumi-800',  nombre: 'MAGLUMI 800' },
  { id: 'fuji',         nombre: 'FUJI NX500' },
  { id: 'fuji-nx600',   nombre: 'FUJI NX600' },
  { id: 'autoscan',     nombre: 'AUTOSCAN' },
  { id: 'minividas',    nombre: 'MINIVIDAS' },
  { id: 'micros',       nombre: 'MICROS' },
  { id: 'sc-120',       nombre: 'SC-120' },
  { id: 'walkaway',     nombre: 'WALKAWAY' },
];

export const RAZONES_CAJUELA = [
  { id: 'dano_servicio',    label: 'Daño de pieza durante el servicio' },
  { id: 'dano_no_reportado', label: 'Pieza dañada y no reportada por el cliente' },
  { id: 'desgaste',         label: 'Desgaste en pieza existente sin alerta aparente' },
  { id: 'otros',            label: 'Otros' },
];

export const suscribirCajuelaInventario = (cajuelaId, callback) => {
  return onSnapshot(collection(db, 'cajuelaInventario'), snap => {
    const data = snap.docs.map(d => ({ id: d.id, ...d.data() }))
      .filter(i => i.cajuelaId === cajuelaId);
    data.sort((a, b) => (a.nombre || '').localeCompare(b.nombre || '', 'es'));
    callback(data);
  });
};

export const suscribirCajuelaMovimientos = (cajuelaId, callback) => {
  return onSnapshot(collection(db, 'cajuelaMovimientos'), snap => {
    const data = snap.docs.map(d => ({ id: d.id, ...d.data() }))
      .filter(m => m.cajuelaId === cajuelaId);
    const toMs = v => v?.toMillis?.() ?? (v ? new Date(v).getTime() : 0);
    data.sort((a, b) => toMs(b.creadoEn) - toMs(a.creadoEn));
    callback(data);
  });
};

const _actualizarInventarioCajuela = async (cajuelaId, nombre, delta, foto, categoria) => {
  const snap = await getDocs(collection(db, 'cajuelaInventario'));
  const item = snap.docs.map(d => ({ id: d.id, ...d.data() }))
    .find(i => i.cajuelaId === cajuelaId && i.nombre === nombre);
  if (item) {
    const updates = { cantidad: Math.max(0, (item.cantidad || 0) + delta) };
    if (foto) updates.foto = foto;
    await updateDoc(doc(db, 'cajuelaInventario', item.id), updates);
  } else if (delta > 0) {
    await addDoc(collection(db, 'cajuelaInventario'), {
      cajuelaId, nombre, cantidad: delta,
      foto: foto || null,
      categoria: categoria || null,
      creadoEn: new Date().toISOString(),
    });
  }
};

export const addCajuelaEntrada = async (cajuelaId, nombre, cantidad, perfil, foto, categoria) => {
  await _actualizarInventarioCajuela(cajuelaId, nombre, cantidad, foto, categoria);
  await addDoc(collection(db, 'cajuelaMovimientos'), {
    cajuelaId, tipo: 'entrada', nombre, cantidad,
    foto: foto || null,
    usuario: perfil?.nombre || perfil?.email || 'Sistema',
    creadoEn: new Date().toISOString(),
  });
};

// --- MINIVIDAS: categorías de inventario ---
export const CATEGORIAS_MINIVIDAS = ['KIT DE TEMPERATURA', 'KIT CLEANER TOOL', 'KIT DE AJUSTES'];

export function categorizarMinividas(nombre) {
  const n = (nombre || '').toUpperCase();
  if (n.includes('CLEANER TOOL')) return 'KIT CLEANER TOOL';
  if (n.includes('TEMPERATURA')) return 'KIT DE TEMPERATURA';
  return 'KIT DE AJUSTES';
}

export const updateCajuelaInventarioItem = async (id, data) => {
  return updateDoc(doc(db, 'cajuelaInventario', id), data);
};

export const deleteCajuelaInventarioItem = async (id) => {
  return deleteDoc(doc(db, 'cajuelaInventario', id));
};

export const addCajuelaSalida = async (cajuelaId, nombre, cantidad, razon, motivo, perfil) => {
  await _actualizarInventarioCajuela(cajuelaId, nombre, -cantidad);
  await addDoc(collection(db, 'cajuelaMovimientos'), {
    cajuelaId, tipo: 'salida', nombre, cantidad, razon,
    motivo: motivo?.trim() || null,
    usuario: perfil?.nombre || perfil?.email || 'Sistema',
    creadoEn: new Date().toISOString(),
  });
};

// --- CAJUELA RETIROS ---
export const suscribirCajuelaRetiroActivo = (cajuelaId, callback) => {
  return onSnapshot(collection(db, 'cajuelaRetiros'), snap => {
    const activo = snap.docs.map(d => ({ id: d.id, ...d.data() }))
      .find(r => r.cajuelaId === cajuelaId && r.estado === 'activo') || null;
    callback(activo);
  });
};

export const addCajuelaRetiro = async (cajuelaId, perfil) => {
  const usuario = perfil?.nombre || perfil?.email || 'Sistema';
  const ref = await addDoc(collection(db, 'cajuelaRetiros'), {
    cajuelaId,
    usuarioNombre: usuario,
    estado: 'activo',
    fechaRetiro: new Date().toISOString(),
    fechaDevolucion: null,
    piezasUsadas: null,
  });
  await addDoc(collection(db, 'cajuelaMovimientos'), {
    cajuelaId,
    tipo: 'retiro',
    usuario,
    creadoEn: new Date().toISOString(),
  });
  return ref;
};

export const completarCajuelaRetiro = async (retiroId, cajuelaId, piezasUsadas, perfil) => {
  const usuario = perfil?.nombre || perfil?.email || 'Sistema';
  await updateDoc(doc(db, 'cajuelaRetiros', retiroId), {
    estado: 'devuelto',
    piezasUsadas,
    fechaDevolucion: new Date().toISOString(),
  });
  await addDoc(collection(db, 'cajuelaMovimientos'), {
    cajuelaId,
    tipo: 'devolucion',
    usuario,
    piezasUsadas,
    creadoEn: new Date().toISOString(),
  });
};

// --- EQUIPO MOVIMIENTOS ---
export const suscribirEquipoMovimientos = (equipoId, callback) => {
  return onSnapshot(collection(db, 'equipoMovimientos'), snap => {
    const data = snap.docs.map(d => ({ id: d.id, ...d.data() }))
      .filter(m => m.equipoId === equipoId);
    const toMs = v => v?.toMillis?.() ?? (v ? new Date(v).getTime() : 0);
    data.sort((a, b) => toMs(b.creadoEn) - toMs(a.creadoEn));
    callback(data);
  });
};

export const addEquipoMovimiento = async (equipoId, tipo, nombre, cantidad, nota, perfil) => {
  await addDoc(collection(db, 'equipoMovimientos'), {
    equipoId, tipo, nombre, cantidad,
    nota: nota?.trim() || null,
    usuario: perfil?.nombre || perfil?.email || 'Sistema',
    creadoEn: new Date().toISOString(),
  });
};

// --- EQUIPOS ---
export const suscribirEquipos = (callback) => {
  return onSnapshot(collection(db, 'equipos'), snap => {
    const data = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    data.sort((a, b) => (a.modelo || '').localeCompare(b.modelo || '', 'es'));
    callback(data);
  });
};

export const getEquipo = async (id) => {
  const snap = await getDoc(doc(db, 'equipos', id));
  return snap.exists() ? { id: snap.id, ...snap.data() } : null;
};

export const addEquipo = async (data) => {
  return addDoc(collection(db, 'equipos'), {
    estadoRevision: 'pendiente',
    ...data,
    creadoEn: new Date().toISOString(),
    actualizadoEn: new Date().toISOString(),
  });
};

// Mismo esquema que marcarRevisionParte: 'pendiente' (default) | 'revisada'.
export const marcarRevisionEquipo = async (id, revisada, perfil) => {
  const cambios = revisada
    ? {
        estadoRevision: 'revisada',
        revisadaPor: perfil?.nombre || perfil?.email || 'Sistema',
        revisadaEn: new Date().toISOString(),
      }
    : { estadoRevision: 'pendiente', revisadaPor: null, revisadaEn: null };
  await updateDoc(doc(db, 'equipos', id), cambios);
  return cambios;
};

export const updateEquipo = async (id, data) => {
  return updateDoc(doc(db, 'equipos', id), { ...data, actualizadoEn: new Date().toISOString() });
};

export const deleteEquipo = async (id) => {
  return deleteDoc(doc(db, 'equipos', id));
};

// --- ÁREA DEL EQUIPO (Ingeniería / Validación) ---
export const AREAS_EQUIPO = [
  { id: 'ingenieria', label: 'Ingeniería' },
  { id: 'validacion', label: 'Validación' },
];

// --- VALIDACIÓN DE EQUIPO (solo equipos de área "validación") ---
// Estado: 'no_validado' (default) | 'validado'. Independiente de estadoRevision,
// que es el check general de inventario y no dice nada sobre si el equipo pasó
// las pruebas de validación.
export const marcarEquipoValidado = async (id, validado, perfil) => {
  const cambios = validado
    ? {
        estadoValidacion: 'validado',
        validadoPor: perfil?.nombre || perfil?.email || 'Sistema',
        validadoEn: new Date().toISOString(),
      }
    : { estadoValidacion: 'no_validado', validadoPor: null, validadoEn: null };
  await updateDoc(doc(db, 'equipos', id), cambios);
  return cambios;
};

// Bitácora de validación: quién revisó el equipo, cuándo, y qué pruebas o
// comentarios dejó. Varias personas pueden ir agregando entradas en el tiempo.
export const suscribirEquipoValidacionNotas = (equipoId, callback) => {
  return onSnapshot(collection(db, 'equipoValidaciones'), snap => {
    const data = snap.docs.map(d => ({ id: d.id, ...d.data() }))
      .filter(n => n.equipoId === equipoId);
    const toMs = v => v?.toMillis?.() ?? (v ? new Date(v).getTime() : 0);
    data.sort((a, b) => toMs(b.creadoEn) - toMs(a.creadoEn));
    callback(data);
  });
};

export const addEquipoValidacionNota = async (equipoId, texto, perfil) => {
  return addDoc(collection(db, 'equipoValidaciones'), {
    equipoId,
    texto: texto.trim(),
    usuario: perfil?.nombre || perfil?.email || 'Sistema',
    creadoEn: new Date().toISOString(),
  });
};

// --- SALIDA DE EQUIPO COMPLETO (desecho / almacén) ---
export const CLASIFICACIONES_SALIDA_EQUIPO = [
  { id: 'desecho', label: 'Desecho' },
  { id: 'almacen', label: 'Almacén' },
];

export const addEquipoSalidaCompleta = async (equipoId, clasificacion, perfil) => {
  const usuario = perfil?.nombre || perfil?.email || 'Sistema';
  await updateDoc(doc(db, 'equipos', equipoId), {
    estadoSalida: clasificacion,
    fechaSalida: new Date().toISOString(),
    salidaPor: usuario,
  });
  await addDoc(collection(db, 'equipoMovimientos'), {
    equipoId,
    tipo: 'salida_equipo',
    nombre: 'Equipo completo',
    clasificacionSalida: clasificacion,
    usuario,
    creadoEn: new Date().toISOString(),
  });
};

// --- USUARIOS ---
export const getUsuarios = async () => {
  const snap = await getDocs(collection(db, 'usuarios'));
  return snap.docs.map(d => ({ id: d.id, ...d.data() }));
};

export const getUsuario = async (uid) => {
  const snap = await getDoc(doc(db, 'usuarios', uid));
  return snap.exists() ? { id: snap.id, ...snap.data() } : null;
};

export const updateUsuario = async (uid, data) => {
  return updateDoc(doc(db, 'usuarios', uid), data);
};

// Crea el perfil en Firestore para una cuenta de Firebase Auth que ya existe
// pero se quedó sin documento en 'usuarios' (ej. se borró por error, o la
// cuenta es de antes de que se empezara a guardar el perfil).
export const crearPerfilUsuario = async (uid, data) => {
  const perfil = {
    rol: 'Técnico',
    creadoEn: new Date().toISOString(),
    ...data,
  };
  await setDoc(doc(db, 'usuarios', uid), perfil);
  return { id: uid, ...perfil };
};

// --- GALERÍA: CATEGORÍAS ---
export const suscribirGaleriaCategorias = (callback) => {
  return onSnapshot(collection(db, 'galeriaCategorias'), snap => {
    const data = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    data.sort((a, b) => (a.nombre || '').localeCompare(b.nombre || '', 'es'));
    callback(data);
  });
};

export const addGaleriaCategoria = async (nombre, perfil, foto) => {
  return addDoc(collection(db, 'galeriaCategorias'), {
    nombre: nombre.trim(),
    foto: foto || null,
    creadoPor: perfil?.nombre || perfil?.email || 'Sistema',
    creadoEn: new Date().toISOString(),
  });
};

export const updateGaleriaCategoria = async (id, data) => {
  return updateDoc(doc(db, 'galeriaCategorias', id), data);
};

export const deleteGaleriaCategoria = async (id) => {
  const subSnap = await getDocs(query(collection(db, 'galeriaSubcategorias'), where('categoriaId', '==', id)));
  for (const subDoc of subSnap.docs) {
    await deleteGaleriaSubcategoria(subDoc.id);
  }
  await deleteDoc(doc(db, 'galeriaCategorias', id));
};

// --- GALERÍA: SUBCATEGORÍAS ---
export const suscribirGaleriaSubcategorias = (categoriaId, callback) => {
  return onSnapshot(collection(db, 'galeriaSubcategorias'), snap => {
    const data = snap.docs.map(d => ({ id: d.id, ...d.data() }))
      .filter(s => s.categoriaId === categoriaId);
    data.sort((a, b) => (a.nombre || '').localeCompare(b.nombre || '', 'es'));
    callback(data);
  });
};

export const addGaleriaSubcategoria = async (categoriaId, nombre, perfil) => {
  return addDoc(collection(db, 'galeriaSubcategorias'), {
    categoriaId,
    nombre: nombre.trim(),
    creadoPor: perfil?.nombre || perfil?.email || 'Sistema',
    creadoEn: new Date().toISOString(),
  });
};

export const deleteGaleriaSubcategoria = async (id) => {
  const imgSnap = await getDocs(query(collection(db, 'galeriaImagenes'), where('subcategoriaId', '==', id)));
  for (const imgDoc of imgSnap.docs) {
    await deleteDoc(doc(db, 'galeriaImagenes', imgDoc.id));
  }
  await deleteDoc(doc(db, 'galeriaSubcategorias', id));
};

// --- GALERÍA: IMÁGENES ---
export const suscribirGaleriaImagenes = (subcategoriaId, callback) => {
  return onSnapshot(collection(db, 'galeriaImagenes'), snap => {
    const data = snap.docs.map(d => ({ id: d.id, ...d.data() }))
      .filter(i => i.subcategoriaId === subcategoriaId);
    const toMs = v => v?.toMillis?.() ?? (v ? new Date(v).getTime() : 0);
    data.sort((a, b) => toMs(b.creadoEn) - toMs(a.creadoEn));
    callback(data);
  });
};

export const addGaleriaImagen = async (subcategoriaId, foto, nota, perfil) => {
  return addDoc(collection(db, 'galeriaImagenes'), {
    subcategoriaId,
    foto,
    nota: nota?.trim() || null,
    usuario: perfil?.nombre || perfil?.email || 'Sistema',
    creadoEn: new Date().toISOString(),
  });
};

export const deleteGaleriaImagen = async (id) => {
  return deleteDoc(doc(db, 'galeriaImagenes', id));
};

// --- CONTACTOS ---
export const suscribirContactos = (callback) => {
  return onSnapshot(collection(db, 'contactos'), snap => {
    const data = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    data.sort((a, b) => (a.nombre || '').localeCompare(b.nombre || '', 'es'));
    callback(data);
  });
};

export const getContacto = async (id) => {
  const snap = await getDoc(doc(db, 'contactos', id));
  return snap.exists() ? { id: snap.id, ...snap.data() } : null;
};

export const addContacto = async (data, perfil) => {
  return addDoc(collection(db, 'contactos'), {
    ...data,
    creadoPor: perfil?.nombre || perfil?.email || 'Sistema',
    creadoEn: new Date().toISOString(),
    actualizadoEn: new Date().toISOString(),
  });
};

export const updateContacto = async (id, data) => {
  return updateDoc(doc(db, 'contactos', id), { ...data, actualizadoEn: new Date().toISOString() });
};

export const deleteContacto = async (id) => {
  return deleteDoc(doc(db, 'contactos', id));
};

// --- ESTADÍSTICAS ---
// Trae en paralelo todas las colecciones necesarias para el reporte de
// estadísticas (una sola lectura, no realtime: es para generar un PDF).
export const getEstadisticas = async () => {
  const col = (nombre) => getDocs(collection(db, nombre)).then(
    snap => snap.docs.map(d => ({ id: d.id, ...d.data() }))
  );
  const [
    partes, movimientos, equipos, equipoMovimientos,
    cajuelaInventario, cajuelaMovimientos, cajuelaRetiros,
    ubicaciones, contactos, usuarios,
    galeriaCategorias, galeriaSubcategorias, galeriaImagenes,
  ] = await Promise.all([
    col('partes'), col('movimientos'), col('equipos'), col('equipoMovimientos'),
    col('cajuelaInventario'), col('cajuelaMovimientos'), col('cajuelaRetiros'),
    col('ubicaciones'), col('contactos'), col('usuarios'),
    col('galeriaCategorias'), col('galeriaSubcategorias'), col('galeriaImagenes'),
  ]);
  return {
    partes, movimientos, equipos, equipoMovimientos,
    cajuelaInventario, cajuelaMovimientos, cajuelaRetiros,
    ubicaciones, contactos, usuarios,
    galeriaCategorias, galeriaSubcategorias, galeriaImagenes,
  };
};

// Carga masiva desde un Excel importado (ver ContactosScreen). `filas` ya
// vienen normalizadas a { activoFracttal, nombre, codigo, ciudad, email, contacto, telefono }.
export const importarContactos = async (filas, perfil) => {
  const usuario = perfil?.nombre || perfil?.email || 'Sistema';
  const ahora = new Date().toISOString();
  const LOTE = 450; // límite de Firestore es 500 operaciones por batch
  for (let i = 0; i < filas.length; i += LOTE) {
    const batch = writeBatch(db);
    filas.slice(i, i + LOTE).forEach(fila => {
      const ref = doc(collection(db, 'contactos'));
      batch.set(ref, { ...fila, creadoPor: usuario, creadoEn: ahora, actualizadoEn: ahora });
    });
    await batch.commit();
  }
  return filas.length;
};
