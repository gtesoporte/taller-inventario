import React, { useEffect, useState } from 'react';
import {
  View, ScrollView, TouchableOpacity, StyleSheet,
  ActivityIndicator, Image, KeyboardAvoidingView, Platform,
} from 'react-native';
import {
  ArrowLeft, Pencil, Trash2, ArrowUp, ArrowDown, Camera, Search,
  CheckCircle2, Hourglass, MapPin, Info, ImagePlus, MessageSquare, X,
} from 'lucide-react-native';
import { seleccionarFoto } from '../utils/fotoHelper';
import Text from '../components/UpperText';
import TextInput from '../components/UpperTextInput';
import ImagenViewer from '../components/ImagenViewer';
import {
  getParte, deleteParte, registrarMovimiento, marcarRevisionParte,
  marcarRevisionPiezaParte, normalizarPiezas, getPiezasParte, guardarPiezaParte,
} from '../config/firestore';
import { useAuth } from '../context/AuthContext';
import { esAdmin } from '../utils/permisos';

function InfoRow({ label, value }) {
  if (value === null || value === undefined || value === '') return null;
  const display = typeof value === 'object' ? JSON.stringify(value) : String(value);
  return (
    <View style={styles.infoRow}>
      <Text style={styles.infoLabel}>{label}</Text>
      <Text style={styles.infoVal}>{display}</Text>
    </View>
  );
}

function formatFecha(ts) {
  try {
    if (!ts) return '';
    const d = ts.toDate ? ts.toDate() : new Date(ts);
    if (isNaN(d.getTime())) return '';
    return d.toLocaleDateString('es-MX', { day: 'numeric', month: 'short', year: 'numeric' });
  } catch { return ''; }
}

function getExistencia(parte) {
  const candidatos = ['existencia', 'existenciaActual', 'existencias', 'cantidad', 'stock', 'piezas', 'inventario', 'total', 'qty'];
  for (const campo of candidatos) {
    if (parte[campo] !== undefined && parte[campo] !== null) return { valor: parte[campo], campo };
  }
  return { valor: 0, campo: null };
}

function extractNombre(val) {
  if (!val) return '';
  if (typeof val === 'object') return val.nombre || val.email || JSON.stringify(val);
  return String(val);
}

export default function DetalleParteScreen({ route, navigation }) {
  const id = route?.params?.id;
  const { perfil } = useAuth();

  const [parte, setParte] = useState(null);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState(null);

  // Movimiento inline
  const [movOp, setMovOp] = useState(null); // null | 'entrada' | 'salida'
  const [movCantidad, setMovCantidad] = useState('1');
  const [movNota, setMovNota] = useState('');
  const [guardandoMov, setGuardandoMov] = useState(false);
  const [existenciaLocal, setExistenciaLocal] = useState(null);

  // Eliminar inline
  const [confirmEliminar, setConfirmEliminar] = useState(false);
  const [eliminando, setEliminando] = useState(false);

  // Revisión
  const [guardandoRev, setGuardandoRev] = useState(false);
  const [guardandoPieza, setGuardandoPieza] = useState(null); // índice de la pieza que se guarda

  // Foto y comentario por pieza: { [indice]: { foto, comentario, ... } }
  const [infoPiezas, setInfoPiezas] = useState({});
  const [editPieza, setEditPieza] = useState(null); // índice en edición
  const [editFoto, setEditFoto] = useState('');
  const [editComentario, setEditComentario] = useState('');
  const [guardandoInfo, setGuardandoInfo] = useState(false);

  const cargarInfoPiezas = () => {
    getPiezasParte(id).then(setInfoPiezas).catch(() => {});
  };

  useEffect(() => {
    if (!id) { setErrorMsg('No se recibió el ID de la refacción.'); setLoading(false); return; }
    getParte(id)
      .then(p => { setParte(p); setLoading(false); })
      .catch(e => { setErrorMsg(e?.message || 'Error al cargar la refacción.'); setLoading(false); });
    cargarInfoPiezas();
  }, [id]);

  const abrirEditPieza = (i) => {
    setEditPieza(i);
    setEditFoto(infoPiezas[i]?.foto || '');
    setEditComentario(infoPiezas[i]?.comentario || '');
  };

  const guardarInfoPieza = async () => {
    setGuardandoInfo(true);
    try {
      const datos = await guardarPiezaParte(id, editPieza, { foto: editFoto, comentario: editComentario }, perfil);
      setInfoPiezas(prev => ({ ...prev, [editPieza]: datos }));
      setEditPieza(null);
    } catch {}
    setGuardandoInfo(false);
  };

  const abrirMovimiento = (op) => {
    setMovOp(op);
    setMovCantidad('1');
    setMovNota('');
  };

  const handleGuardarMovimiento = async () => {
    const cant = parseInt(movCantidad, 10);
    if (!cant || cant <= 0) return;
    setGuardandoMov(true);
    try {
      const nuevaExistencia = await registrarMovimiento(id, movOp, cant, movNota, perfil);
      setExistenciaLocal(nuevaExistencia);
      setMovOp(null);
      // La revisión por pieza se ajusta con la existencia: recargar la ficha.
      getParte(id).then(p => { if (p) setParte(p); }).catch(() => {});
      cargarInfoPiezas();
      setEditPieza(null);
    } catch {}
    setGuardandoMov(false);
  };

  const cambiarRevision = async (revisada) => {
    setGuardandoRev(true);
    try {
      const cambios = await marcarRevisionParte(id, revisada, perfil);
      setParte(prev => ({ ...prev, ...cambios }));
    } catch {}
    setGuardandoRev(false);
  };

  const cambiarRevisionPieza = async (indice, revisada) => {
    setGuardandoPieza(indice);
    try {
      const cambios = await marcarRevisionPiezaParte(id, indice, revisada, perfil);
      setParte(prev => ({ ...prev, ...cambios }));
    } catch {}
    setGuardandoPieza(null);
  };

  const handleEliminar = async () => {
    setEliminando(true);
    try {
      await deleteParte(id);
      navigation.goBack();
    } catch {
      setEliminando(false);
      setConfirmEliminar(false);
    }
  };

  if (loading) {
    return <View style={styles.center}><ActivityIndicator size="large" color="#1565C0" /></View>;
  }
  if (errorMsg) {
    return (
      <View style={styles.center}>
        <Text style={{ color: '#c00', textAlign: 'center', padding: 20 }}>Error: {errorMsg}</Text>
        <TouchableOpacity style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }} onPress={() => navigation.goBack()}>
          <ArrowLeft size={14} color="#1565C0" /><Text style={{ color: '#1565C0' }}>Volver</Text>
        </TouchableOpacity>
      </View>
    );
  }
  if (!parte) {
    return (
      <View style={styles.center}>
        <Text style={{ color: '#999', marginBottom: 16 }}>No encontrada (id: {id})</Text>
        <TouchableOpacity style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }} onPress={() => navigation.goBack()}>
          <ArrowLeft size={14} color="#1565C0" /><Text style={{ color: '#1565C0' }}>Volver</Text>
        </TouchableOpacity>
      </View>
    );
  }

  const existencia = existenciaLocal ?? getExistencia(parte).valor;
  const esEntradaActiva = movOp === 'entrada';
  const esSalidaActiva = movOp === 'salida';
  const puedeEditar = esAdmin(perfil);
  const revisada = parte.estadoRevision === 'revisada';
  const porPieza = existencia > 1;
  const piezas = porPieza ? normalizarPiezas(parte, existencia) : [];
  const nRevisadas = piezas.filter(p => p.revisada).length;
  const todasRevisadas = porPieza && nRevisadas === piezas.length;

  return (
    <KeyboardAvoidingView style={styles.container} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      {/* HEADER */}
      <View style={styles.header}>
        <View style={styles.headerTop}>
          <TouchableOpacity style={styles.volverRow} onPress={() => navigation.goBack()}>
            <ArrowLeft size={14} color="rgba(255,255,255,0.8)" />
            <Text style={styles.volver}>Volver</Text>
          </TouchableOpacity>
          <View style={styles.headerBtns}>
            {puedeEditar && (
              <TouchableOpacity style={styles.editarBtn} onPress={() => navigation.navigate('FormParte', { id, parte })}>
                <Pencil size={13} color="#fff" />
                <Text style={styles.editarText}>Editar</Text>
              </TouchableOpacity>
            )}
            {puedeEditar && (confirmEliminar ? (
              <View style={styles.eliminarConfirm}>
                <TouchableOpacity style={styles.eliminarSiBtn} onPress={handleEliminar} disabled={eliminando}>
                  {eliminando
                    ? <ActivityIndicator color="#fff" size="small" />
                    : <Text style={styles.eliminarSiText}>Eliminar</Text>
                  }
                </TouchableOpacity>
                <TouchableOpacity onPress={() => setConfirmEliminar(false)}>
                  <Text style={styles.eliminarNoText}>No</Text>
                </TouchableOpacity>
              </View>
            ) : (
              <TouchableOpacity style={styles.eliminarBtn} onPress={() => setConfirmEliminar(true)}>
                <Trash2 size={16} color="#fff" />
              </TouchableOpacity>
            ))}
          </View>
        </View>

        <Text style={styles.nombre}>{parte.nombre ? String(parte.nombre).toUpperCase() : '—'}</Text>

        {/* Existencia + botones de movimiento */}
        <View style={styles.existenciaRow}>
          <View style={[
            styles.existenciaCard,
            existencia <= 0 && styles.existenciaCardRed,
          ]}>
            <Text style={styles.existenciaNum}>{existencia}</Text>
            <Text style={styles.existenciaLabel}> piezas</Text>
          </View>
          <View style={styles.movBtns}>
            <TouchableOpacity
              style={[styles.movBtn, styles.movBtnRow, styles.entradaBtn, esEntradaActiva && styles.movBtnActive]}
              onPress={() => movOp === 'entrada' ? setMovOp(null) : abrirMovimiento('entrada')}
            >
              <ArrowUp size={13} color="#fff" />
              <Text style={styles.movBtnText}>Entrada</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.movBtn, styles.movBtnRow, styles.salidaBtn, esSalidaActiva && styles.movBtnActive]}
              onPress={() => movOp === 'salida' ? setMovOp(null) : abrirMovimiento('salida')}
            >
              <ArrowDown size={13} color="#fff" />
              <Text style={styles.movBtnText}>Salida</Text>
            </TouchableOpacity>
          </View>
        </View>
      </View>

      {/* PANEL DE MOVIMIENTO */}
      {movOp && (
        <View style={[styles.movPanel, esEntradaActiva ? styles.movPanelEntrada : styles.movPanelSalida]}>
          <View style={styles.movPanelTituloRow}>
            {esEntradaActiva ? <ArrowUp size={15} color="#2E7D32" /> : <ArrowDown size={15} color="#C62828" />}
            <Text style={styles.movPanelTitulo}>
              {esEntradaActiva ? 'Registrar entrada' : 'Registrar salida'}
            </Text>
          </View>
          <View style={styles.movPanelRow}>
            <View style={styles.movCantidadBox}>
              <Text style={styles.movCantidadLabel}>Cantidad</Text>
              <TextInput
                style={styles.movCantidadInput}
                value={movCantidad}
                onChangeText={setMovCantidad}
                keyboardType="numeric"
                selectTextOnFocus
              />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={styles.movCantidadLabel}>Nota / Motivo (opcional)</Text>
              <TextInput
                style={styles.movNotaInput}
                value={movNota}
                onChangeText={setMovNota}
                placeholder="Ej: Mantenimiento preventivo"
                placeholderTextColor="#bbb"
              />
            </View>
          </View>
          <View style={styles.movPanelBtns}>
            <TouchableOpacity style={styles.movCancelarBtn} onPress={() => setMovOp(null)} disabled={guardandoMov}>
              <Text style={styles.movCancelarText}>Cancelar</Text>
            </TouchableOpacity>
            <TouchableOpacity style={[styles.movConfirmarBtn, esEntradaActiva ? styles.movConfirmarEntrada : styles.movConfirmarSalida]} onPress={handleGuardarMovimiento} disabled={guardandoMov}>
              {guardandoMov
                ? <ActivityIndicator color="#fff" size="small" />
                : <Text style={styles.movConfirmarText}>Confirmar</Text>
              }
            </TouchableOpacity>
          </View>
        </View>
      )}

      {/* CONTENIDO */}
      <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 60 }}>
        {parte.foto ? (
          <>
            <View style={styles.seccionRow}>
              <Camera size={13} color="#555" />
              <Text style={styles.seccion}>FOTO DE REFERENCIA</Text>
            </View>
            <ImagenViewer uri={String(parte.foto)}>
              <Image source={{ uri: String(parte.foto) }} style={styles.foto} resizeMode="cover" />
            </ImagenViewer>
          </>
        ) : null}

        <View style={styles.seccionRow}>
          <Search size={13} color="#555" />
          <Text style={styles.seccion}>REVISIÓN</Text>
        </View>
        {porPieza ? (
          <View style={[styles.revPiezasBox, todasRevisadas ? styles.revBoxOk : styles.revBoxPend]}>
            <View style={styles.revPiezasHeader}>
              <View style={[styles.revEstadoRow, { flex: 1 }]}>
                {todasRevisadas ? <CheckCircle2 size={15} color="#2E7D32" /> : <Hourglass size={15} color="#E65100" />}
                <Text style={[styles.revEstado, { color: todasRevisadas ? '#2E7D32' : '#E65100' }]}>
                  {nRevisadas} de {piezas.length} revisadas
                </Text>
              </View>
              <TouchableOpacity
                style={[styles.revBtn, todasRevisadas ? styles.revBtnPend : styles.revBtnOk]}
                onPress={() => cambiarRevision(!todasRevisadas)}
                disabled={guardandoRev || guardandoPieza !== null}
              >
                {guardandoRev
                  ? <ActivityIndicator color="#fff" size="small" />
                  : <Text style={styles.revBtnText}>{todasRevisadas ? 'Todas pendientes' : 'Marcar todas'}</Text>
                }
              </TouchableOpacity>
            </View>
            {piezas.map((p, i) => {
              const info = infoPiezas[i];
              const editando = editPieza === i;
              return (
              <View key={i} style={styles.piezaCard}>
              <View style={styles.piezaRow}>
                {info?.foto ? (
                  <ImagenViewer uri={info.foto}>
                    <Image source={{ uri: info.foto }} style={styles.piezaThumb} resizeMode="cover" />
                  </ImagenViewer>
                ) : null}
                <View style={{ flex: 1 }}>
                  <View style={styles.revEstadoRow}>
                    {p.revisada ? <CheckCircle2 size={14} color="#2E7D32" /> : <Hourglass size={14} color="#E65100" />}
                    <Text style={styles.piezaNombre}>Pieza {i + 1}</Text>
                    <Text style={[styles.piezaEstado, { color: p.revisada ? '#2E7D32' : '#E65100' }]}>
                      {p.revisada ? 'Revisada' : 'Pendiente'}
                    </Text>
                  </View>
                  {p.revisada && p.revisadaPor ? (
                    <Text style={styles.revSub}>{extractNombre(p.revisadaPor)} · {formatFecha(p.revisadaEn)}</Text>
                  ) : null}
                </View>
                <TouchableOpacity
                  style={[styles.piezaBtn, p.revisada ? styles.revBtnPend : styles.revBtnOk]}
                  onPress={() => cambiarRevisionPieza(i, !p.revisada)}
                  disabled={guardandoRev || guardandoPieza !== null}
                >
                  {guardandoPieza === i
                    ? <ActivityIndicator color="#fff" size="small" />
                    : <Text style={styles.revBtnText}>{p.revisada ? 'Pendiente' : 'Revisada'}</Text>
                  }
                </TouchableOpacity>
                <TouchableOpacity
                  style={styles.piezaEditBtn}
                  onPress={() => (editando ? setEditPieza(null) : abrirEditPieza(i))}
                  disabled={guardandoInfo}
                >
                  {editando ? <X size={16} color="#555" /> : <Pencil size={15} color="#085686" />}
                </TouchableOpacity>
              </View>

              {info?.comentario && !editando ? (
                <View style={styles.piezaComentarioRow}>
                  <MessageSquare size={12} color="#888" />
                  <Text style={styles.piezaComentario}>{info.comentario}</Text>
                </View>
              ) : null}

              {editando ? (
                <View style={styles.piezaEditPanel}>
                  <Text style={styles.movCantidadLabel}>Imagen de referencia</Text>
                  {editFoto ? (
                    <View style={styles.piezaFotoEditRow}>
                      <ImagenViewer uri={editFoto}>
                        <Image source={{ uri: editFoto }} style={styles.piezaFotoPreview} resizeMode="cover" />
                      </ImagenViewer>
                      <TouchableOpacity style={styles.piezaQuitarFoto} onPress={() => setEditFoto('')}>
                        <X size={13} color="#C62828" />
                        <Text style={styles.piezaQuitarFotoText}>Quitar foto</Text>
                      </TouchableOpacity>
                    </View>
                  ) : (
                    <View style={styles.piezaFotoBtns}>
                      <TouchableOpacity style={styles.piezaFotoBtn} onPress={() => seleccionarFoto(setEditFoto, 'camara')}>
                        <Camera size={14} color="#085686" />
                        <Text style={styles.piezaFotoBtnText}>Cámara</Text>
                      </TouchableOpacity>
                      <TouchableOpacity style={styles.piezaFotoBtn} onPress={() => seleccionarFoto(setEditFoto, 'galeria')}>
                        <ImagePlus size={14} color="#085686" />
                        <Text style={styles.piezaFotoBtnText}>Galería / PC</Text>
                      </TouchableOpacity>
                    </View>
                  )}
                  <Text style={[styles.movCantidadLabel, { marginTop: 10 }]}>Comentario</Text>
                  <TextInput
                    style={styles.piezaComentarioInput}
                    value={editComentario}
                    onChangeText={setEditComentario}
                    placeholder="Ej: Tiene un golpe en la carcasa"
                    placeholderTextColor="#bbb"
                    multiline
                  />
                  <View style={[styles.movPanelBtns, { marginTop: 10 }]}>
                    <TouchableOpacity style={styles.movCancelarBtn} onPress={() => setEditPieza(null)} disabled={guardandoInfo}>
                      <Text style={styles.movCancelarText}>Cancelar</Text>
                    </TouchableOpacity>
                    <TouchableOpacity style={[styles.movConfirmarBtn, { backgroundColor: '#085686' }]} onPress={guardarInfoPieza} disabled={guardandoInfo}>
                      {guardandoInfo
                        ? <ActivityIndicator color="#fff" size="small" />
                        : <Text style={styles.movConfirmarText}>Guardar</Text>
                      }
                    </TouchableOpacity>
                  </View>
                </View>
              ) : null}
              </View>
              );
            })}
          </View>
        ) : (
        <View style={[styles.revBox, revisada ? styles.revBoxOk : styles.revBoxPend]}>
          <View style={{ flex: 1 }}>
            <View style={styles.revEstadoRow}>
              {revisada ? <CheckCircle2 size={15} color="#2E7D32" /> : <Hourglass size={15} color="#E65100" />}
              <Text style={[styles.revEstado, { color: revisada ? '#2E7D32' : '#E65100' }]}>
                {revisada ? 'Revisada' : 'Pendiente de revisar'}
              </Text>
            </View>
            {revisada && parte.revisadaPor ? (
              <Text style={styles.revSub}>{extractNombre(parte.revisadaPor)} · {formatFecha(parte.revisadaEn)}</Text>
            ) : null}
          </View>
          <TouchableOpacity
            style={[styles.revBtn, revisada ? styles.revBtnPend : styles.revBtnOk]}
            onPress={() => cambiarRevision(!revisada)}
            disabled={guardandoRev}
          >
            {guardandoRev
              ? <ActivityIndicator color="#fff" size="small" />
              : <Text style={styles.revBtnText}>{revisada ? 'Marcar pendiente' : 'Marcar revisada'}</Text>
            }
          </TouchableOpacity>
        </View>
        )}

        <View style={styles.seccionRow}>
          <MapPin size={13} color="#555" />
          <Text style={styles.seccion}>UBICACIÓN</Text>
        </View>
        <View style={styles.ubicBox}>
          <Text style={styles.ubicText}>{parte.ubicacion || '—'}</Text>
        </View>

        <View style={styles.seccionRow}>
          <Info size={13} color="#555" />
          <Text style={styles.seccion}>INFORMACIÓN</Text>
        </View>
        <View style={styles.infoBox}>
          <InfoRow label="Fabricante"           value={parte.fabricante} />
          <InfoRow label="Código / N° de parte" value={parte.codigo} />
          <InfoRow label="Descripción"          value={parte.descripcion} />
          <InfoRow label="Observaciones"        value={parte.observaciones} />
          <InfoRow label="Número de serie"      value={parte.numeroSerie} />
          <InfoRow label="Registrada por"       value={extractNombre(parte.creadoPor)} />
          <InfoRow label="Registrada"           value={formatFecha(parte.creadoEn)} />
          <InfoRow label="Actualizada"          value={formatFecha(parte.actualizadoEn)} />
          <InfoRow label="Actualizada por"      value={extractNombre(parte.actualizadoPor)} />
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const AZUL = '#085686'; // DISA blue
const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#EEF2F7' },
  center: { flex: 1, justifyContent: 'center', alignItems: 'center' },
  header: { backgroundColor: AZUL, padding: 18, paddingTop: 50 },
  headerTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 },
  volverRow: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  volver: { color: 'rgba(255,255,255,0.8)', fontSize: 15 },
  headerBtns: { flexDirection: 'row', gap: 10, alignItems: 'center' },
  editarBtn: { flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: 'rgba(255,255,255,0.15)', borderRadius: 20, paddingHorizontal: 14, paddingVertical: 6 },
  editarText: { color: '#fff', fontWeight: '600', fontSize: 13 },
  eliminarBtn: { padding: 6 },
  eliminarConfirm: { flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: 'rgba(0,0,0,0.2)', borderRadius: 20, paddingHorizontal: 10, paddingVertical: 4 },
  eliminarSiBtn: { backgroundColor: '#C62828', borderRadius: 12, paddingHorizontal: 10, paddingVertical: 4 },
  eliminarSiText: { color: '#fff', fontWeight: '700', fontSize: 12 },
  eliminarNoText: { color: 'rgba(255,255,255,0.8)', fontWeight: '600', fontSize: 13 },
  nombre: { fontSize: 20, fontWeight: '900', color: '#fff', marginBottom: 14 },
  existenciaRow: { flexDirection: 'row', alignItems: 'center', gap: 12, flexWrap: 'wrap' },
  existenciaCard: { flexDirection: 'row', alignItems: 'baseline', backgroundColor: 'rgba(255,255,255,0.12)', borderRadius: 14, paddingHorizontal: 18, paddingVertical: 12 },
  existenciaCardRed: { backgroundColor: 'rgba(244,67,54,0.25)' },
  existenciaNum: { fontSize: 32, fontWeight: '900', color: '#fff' },
  existenciaLabel: { fontSize: 15, color: 'rgba(255,255,255,0.75)', marginLeft: 6 },
  movBtns: { flexDirection: 'row', gap: 8 },
  movBtn: { borderRadius: 20, paddingHorizontal: 16, paddingVertical: 8 },
  movBtnRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  entradaBtn: { backgroundColor: 'rgba(76,175,80,0.25)', borderWidth: 1, borderColor: 'rgba(76,175,80,0.5)' },
  salidaBtn: { backgroundColor: 'rgba(244,67,54,0.2)', borderWidth: 1, borderColor: 'rgba(244,67,54,0.4)' },
  movBtnActive: { opacity: 0.6 },
  movBtnText: { color: '#fff', fontWeight: '700', fontSize: 13 },
  // Panel movimiento
  movPanel: { padding: 16, borderBottomWidth: 1 },
  movPanelEntrada: { backgroundColor: '#E8F5E9', borderBottomColor: '#A5D6A7' },
  movPanelSalida: { backgroundColor: '#FFEBEE', borderBottomColor: '#EF9A9A' },
  movPanelTituloRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 10 },
  movPanelTitulo: { fontSize: 14, fontWeight: '800', color: '#1a1a2e' },
  movPanelRow: { flexDirection: 'row', gap: 10, marginBottom: 10 },
  movCantidadBox: { width: 80 },
  movCantidadLabel: { fontSize: 11, fontWeight: '700', color: '#666', marginBottom: 4 },
  movCantidadInput: { backgroundColor: '#fff', borderRadius: 10, padding: 10, fontSize: 18, fontWeight: '800', textAlign: 'center', borderWidth: 1, borderColor: '#ddd', color: '#1a1a2e' },
  movNotaInput: { backgroundColor: '#fff', borderRadius: 10, padding: 10, fontSize: 14, borderWidth: 1, borderColor: '#ddd', color: '#1a1a2e' },
  movPanelBtns: { flexDirection: 'row', gap: 10 },
  movCancelarBtn: { flex: 1, backgroundColor: '#fff', borderRadius: 10, padding: 12, alignItems: 'center', borderWidth: 1, borderColor: '#ddd' },
  movCancelarText: { color: '#555', fontWeight: '700' },
  movConfirmarBtn: { flex: 2, borderRadius: 10, padding: 12, alignItems: 'center' },
  movConfirmarEntrada: { backgroundColor: '#2E7D32' },
  movConfirmarSalida: { backgroundColor: '#C62828' },
  movConfirmarText: { color: '#fff', fontWeight: '700', fontSize: 15 },
  // Revisión
  revBox: { flexDirection: 'row', alignItems: 'center', gap: 12, borderRadius: 12, padding: 14, borderWidth: 1 },
  revBoxOk: { backgroundColor: '#E8F5E9', borderColor: '#A5D6A7' },
  revBoxPend: { backgroundColor: '#FFF3E0', borderColor: '#FFCC80' },
  revEstadoRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  revEstado: { fontSize: 15, fontWeight: '800' },
  revSub: { fontSize: 12, color: '#666', marginTop: 3 },
  revBtn: { borderRadius: 10, paddingHorizontal: 14, paddingVertical: 10, minWidth: 120, alignItems: 'center' },
  revBtnOk: { backgroundColor: '#2E7D32' },
  revBtnPend: { backgroundColor: '#E65100' },
  revBtnText: { color: '#fff', fontWeight: '700', fontSize: 12 },
  revPiezasBox: { borderRadius: 12, padding: 14, borderWidth: 1, gap: 10 },
  revPiezasHeader: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  piezaCard: { backgroundColor: '#fff', borderRadius: 10, paddingHorizontal: 12, paddingVertical: 10, gap: 8 },
  piezaRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  piezaThumb: { width: 44, height: 44, borderRadius: 8, backgroundColor: '#e0e0e0' },
  piezaEditBtn: { padding: 6 },
  piezaComentarioRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 6, backgroundColor: '#F5F7FA', borderRadius: 8, padding: 8 },
  piezaComentario: { flex: 1, fontSize: 13, color: '#444' },
  piezaEditPanel: { borderTopWidth: 1, borderTopColor: '#eee', paddingTop: 10 },
  piezaFotoEditRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  piezaFotoPreview: { width: 90, height: 90, borderRadius: 10, backgroundColor: '#e0e0e0' },
  piezaQuitarFoto: { flexDirection: 'row', alignItems: 'center', gap: 4, padding: 6 },
  piezaQuitarFotoText: { color: '#C62828', fontWeight: '700', fontSize: 12 },
  piezaFotoBtns: { flexDirection: 'row', gap: 8 },
  piezaFotoBtn: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, borderWidth: 1, borderColor: '#BBDEFB', backgroundColor: '#E3F2FD', borderRadius: 10, paddingVertical: 10 },
  piezaFotoBtnText: { color: '#085686', fontWeight: '700', fontSize: 12 },
  piezaComentarioInput: { backgroundColor: '#fff', borderRadius: 10, padding: 10, fontSize: 14, borderWidth: 1, borderColor: '#ddd', color: '#1a1a2e', minHeight: 60, textAlignVertical: 'top' },
  piezaNombre: { fontSize: 14, fontWeight: '800', color: '#1a1a2e' },
  piezaEstado: { fontSize: 12, fontWeight: '700' },
  piezaBtn: { borderRadius: 10, paddingHorizontal: 12, paddingVertical: 8, minWidth: 90, alignItems: 'center' },
  // Contenido
  seccionRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 10, marginTop: 18 },
  seccion: { fontSize: 12, fontWeight: '800', color: '#555', letterSpacing: 0.5 },
  foto: { width: '100%', height: 220, borderRadius: 14, marginBottom: 4, backgroundColor: '#e0e0e0' },
  ubicBox: { backgroundColor: '#fff', borderRadius: 12, padding: 16 },
  ubicText: { fontSize: 18, fontWeight: '700', color: '#1a1a2e' },
  infoBox: { backgroundColor: '#fff', borderRadius: 12, overflow: 'hidden' },
  infoRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 14, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: '#f3f3f3' },
  infoLabel: { fontSize: 14, color: '#666', flex: 1 },
  infoVal: { fontSize: 14, fontWeight: '600', color: '#1a1a2e', maxWidth: '55%', textAlign: 'right' },
});
