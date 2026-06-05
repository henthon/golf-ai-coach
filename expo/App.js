import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  StyleSheet,
  View,
  Text,
  TouchableOpacity,
  ScrollView,
  SafeAreaView,
  Dimensions,
  Vibration,
} from 'react-native';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { Gyroscope } from 'expo-sensors';
import * as Speech from 'expo-speech';
import { StatusBar } from 'expo-status-bar';

// ── Design tokens ─────────────────────────────────────────────────────────────
const C = {
  bg: '#08111f',
  panel: 'rgba(15,23,42,0.95)',
  line: 'rgba(226,232,240,0.16)',
  text: '#f8fafc',
  muted: '#a7b3c7',
  soft: '#cbd5e1',
  accent: '#30d5a8',
  accent2: '#f5c84b',
  danger: '#fb7185',
  blue: '#60a5fa',
};

// ── Coach config ──────────────────────────────────────────────────────────────
const STRICTNESS = {
  1: { label: '少说', cooldown: 7000, threshold: 1.4, swayLimit: 0.20 },
  2: { label: '平衡', cooldown: 4800, threshold: 1.2, swayLimit: 0.16 },
  3: { label: '严格', cooldown: 3000, threshold: 1.0, swayLimit: 0.12 },
};

const MODES = {
  side:     '侧面视角',
  downline: '后方视角',
  fitness:  '通用运动',
};

// ── Coaching cue engine (ported from web app) ─────────────────────────────────
function chooseCue({ tempo, peakRate, stability, range, swingCount, mode }) {
  const cues = [];

  if (tempo < 0.95) {
    cues.push({ w: 5, text: '这杆节奏太急。下一杆上杆慢一点，转身完成后再启动下杆。' });
  }
  if (tempo > 2.2) {
    cues.push({ w: 3, text: '节奏有点拖。保持准备动作安静，然后用一个连续的节拍挥过去。' });
  }
  if (stability < 0.52) {
    cues.push({ w: 5, text: mode === 'downline'
      ? '身体横向晃动偏多。下一杆让胸口绕脊柱转，不要左右追球。'
      : '重心横移偏多。下一杆右脚内侧稳住，像绕身体中轴转过去。'
    });
  }
  if (range < 38) {
    cues.push({ w: 4, text: '动作幅度偏小。先不加力，把肩膀转满，再让手臂自然跟上。' });
  }
  if (peakRate > 5.5 && tempo >= 0.95 && tempo <= 2.2) {
    cues.push({ w: 2, text: '这杆下杆发力不错。保持节奏，复制这个下杆速度。' });
  }
  if (stability > 0.78 && range > 60 && swingCount > 1) {
    cues.push({ w: 1, text: '这杆整体更稳定。记住这个节奏，下一杆复制同样的上杆速度。' });
  }
  if (!cues.length) {
    cues.push({ w: 1, text: '这一杆没有明显问题。继续保持同样的节奏。' });
  }

  return cues.sort((a, b) => b.w - a.w)[0].text;
}

// ── Main app ──────────────────────────────────────────────────────────────────
const { height: SCREEN_H } = Dimensions.get('window');

export default function App() {
  const [camPerm, requestCamPerm] = useCameraPermissions();

  // Session state
  const [running, setRunning] = useState(false);
  const [muted, setMuted]     = useState(false);
  const [mode, setMode]       = useState('side');
  const [strictness, setStrictness] = useState(2);
  const [phase, setPhase]     = useState('idle'); // idle|calibrating|ready|swinging

  // Display
  const [statusText, setStatusText]         = useState('点击开始，把手机放进口袋或夹在腰带上');
  const [currentTip, setCurrentTip]         = useState('开始后保持静止 2 秒完成校准，然后正常挥杆。耳机里会播报最关键的一条提示。');
  const [tempoDisp, setTempoDisp]           = useState('--');
  const [stabilityDisp, setStabilityDisp]   = useState('--');
  const [rangeDisp, setRangeDisp]           = useState('--');
  const [swingCount, setSwingCount]         = useState(0);
  const [cueCount, setCueCount]             = useState(0);
  const [clock, setClock]                   = useState('00:00');
  const [bestTempo, setBestTempo]           = useState(null);
  const [consistencyAvg, setConsistencyAvg] = useState(null);
  const [cueLog, setCueLog]                 = useState([]);

  // Refs — high-frequency sensor callbacks capture these
  const runningRef    = useRef(false);
  const mutedRef      = useRef(false);
  const modeRef       = useRef('side');
  const strictRef     = useRef(2);
  const phaseRef      = useRef('idle');
  const sessionStart  = useRef(null);
  const swingRef      = useRef(null);
  const samplesRef    = useRef([]);
  const quietStart    = useRef(null);
  const lastCueAt     = useRef(0);
  const lastCueText   = useRef('');
  const swingCountRef = useRef(0);
  const consistencyRef= useRef([]);
  const bestTempoRef  = useRef(null);
  const gyroSub       = useRef(null);
  const clockTimer    = useRef(null);

  // Keep refs in sync
  useEffect(() => { runningRef.current = running; }, [running]);
  useEffect(() => { mutedRef.current = muted; },    [muted]);
  useEffect(() => { modeRef.current = mode; },      [mode]);
  useEffect(() => { strictRef.current = strictness; }, [strictness]);

  // ── Speech ────────────────────────────────────────────────────────────────
  const speak = useCallback((text, force = false) => {
    if (mutedRef.current && !force) return;
    Speech.stop();
    Speech.speak(text, { language: 'zh-CN', rate: 0.88, pitch: 1.03 });
  }, []);

  // ── Cue dispatch ──────────────────────────────────────────────────────────
  const addCue = useCallback((text, force = false) => {
    const now = Date.now();
    const cfg = STRICTNESS[strictRef.current];
    if (!force && text === lastCueText.current && now - lastCueAt.current < 10000) return;
    if (!force && now - lastCueAt.current < cfg.cooldown) return;

    lastCueAt.current   = force ? 0 : now;
    lastCueText.current = text;

    setCurrentTip(text);
    setCueLog(prev => [{
      id: now,
      time: new Date().toLocaleTimeString('zh-Hans', { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
      text,
    }, ...prev].slice(0, 20));
    setCueCount(c => c + 1);
    speak(text, true);
    Vibration.vibrate(40);
  }, [speak]);

  // ── Swing analysis ────────────────────────────────────────────────────────
  const finishSwing = useCallback((swing) => {
    const duration = (swing.endedAt - swing.startedAt) / 1000;
    if (duration < 0.65 || swing.peakRate < 1.4) return; // filter twitches

    const tempo = Math.max(0.5, Math.min(3.5, duration));

    // Stability: how consistent the primary rotation axis was
    const zRates = swing.samples.map(s => Math.abs(s.z));
    const mean = zRates.reduce((a, b) => a + b, 0) / zRates.length;
    const variance = zRates.reduce((sum, v) => sum + (v - mean) ** 2, 0) / zRates.length;
    const stability = Math.max(0, Math.min(1, 1 - variance / (swing.peakRate ** 2 + 0.01)));

    // Range: total rotation amount (integral estimate), scaled 0–100
    const range = Math.min(100, Math.round(swing.totalRotation * 16));

    const stabilityScore = Math.round(stability * 100);
    const tempoScore     = Math.round(100 - Math.min(70, Math.abs(tempo - 1.45) * 42));
    const combined       = Math.round(tempoScore * 0.45 + stabilityScore * 0.35 + range * 0.20);

    // Update counters
    swingCountRef.current += 1;
    setSwingCount(swingCountRef.current);

    if (!bestTempoRef.current || Math.abs(tempo - 1.45) < Math.abs(bestTempoRef.current - 1.45)) {
      bestTempoRef.current = tempo;
      setBestTempo(tempo.toFixed(1) + 's');
    }
    consistencyRef.current = [...consistencyRef.current, combined].slice(-8);
    const avg = Math.round(consistencyRef.current.reduce((a, b) => a + b, 0) / consistencyRef.current.length);
    setConsistencyAvg(avg);

    setTempoDisp(tempo.toFixed(1) + 's');
    setStabilityDisp(String(stabilityScore));
    setRangeDisp(String(range));

    addCue(chooseCue({
      tempo, peakRate: swing.peakRate, stability, range,
      swingCount: swingCountRef.current, mode: modeRef.current,
    }));
  }, [addCue]);

  // ── Gyroscope handler ─────────────────────────────────────────────────────
  const handleGyro = useCallback(({ x, y, z }) => {
    if (!runningRef.current) return;

    const rotRate = Math.sqrt(x * x + y * y + z * z);
    const now     = Date.now();
    const cfg     = STRICTNESS[strictRef.current];

    samplesRef.current.push({ x, y, z, rotRate, t: now });
    if (samplesRef.current.length > 120) samplesRef.current.shift();

    const recent   = samplesRef.current.slice(-6);
    const avgRate  = recent.reduce((s, r) => s + r.rotRate, 0) / recent.length;

    // ── Calibration phase ─────────────────────────────────────────────────
    if (phaseRef.current === 'calibrating') {
      if (avgRate < 0.28) {
        if (!quietStart.current) quietStart.current = now;
        if (now - quietStart.current > 1800) {
          phaseRef.current = 'ready';
          setPhase('ready');
          setStatusText('已校准，可以挥杆');
          speak('已校准。现在挥杆，动作完成后我只播报一条最关键提示。', true);
        }
      } else {
        quietStart.current = null;
        setStatusText('校准中，请站稳…');
      }
      return;
    }

    // ── Ready phase: watch for swing start ────────────────────────────────
    if (phaseRef.current === 'ready') {
      if (avgRate > cfg.threshold * 1.25) {
        phaseRef.current = 'swinging';
        setPhase('swinging');
        setStatusText('检测到挥杆…');
        swingRef.current = {
          startedAt:     now,
          peakRate:      avgRate,
          totalRotation: 0,
          samples:       [{ x, y, z, rotRate, t: now }],
        };
      }
      return;
    }

    // ── Swinging phase: track until quiet ────────────────────────────────
    if (phaseRef.current === 'swinging' && swingRef.current) {
      const sw      = swingRef.current;
      const elapsed = now - sw.startedAt;
      const dt      = recent.length > 1
        ? (recent[recent.length - 1].t - recent[0].t) / (recent.length - 1) / 1000
        : 0.05;

      sw.peakRate      = Math.max(sw.peakRate, avgRate);
      sw.totalRotation += rotRate * dt;
      sw.samples.push({ x, y, z, rotRate, t: now });

      const quietAgain = avgRate < cfg.threshold * 0.45 && elapsed > 650;
      const timeout    = elapsed > 5000;
      if (quietAgain || timeout) {
        sw.endedAt       = now;
        phaseRef.current = 'ready';
        setPhase('ready');
        setStatusText('实时分析中');
        finishSwing(sw);
        swingRef.current = null;
      }
    }
  }, [speak, finishSwing]);

  // ── Session start / stop ──────────────────────────────────────────────────
  const startSession = useCallback(async () => {
    if (!camPerm?.granted) requestCamPerm();

    setRunning(true);
    runningRef.current  = true;
    sessionStart.current = Date.now();

    // Reset all counters
    swingCountRef.current  = 0;
    consistencyRef.current = [];
    bestTempoRef.current   = null;
    setSwingCount(0); setCueCount(0); setClock('00:00');
    setBestTempo(null); setConsistencyAvg(null);
    setTempoDisp('--'); setStabilityDisp('--'); setRangeDisp('--');
    setCueLog([]);

    // Reset detection state
    phaseRef.current  = 'calibrating';
    setPhase('calibrating');
    quietStart.current  = null;
    samplesRef.current  = [];
    swingRef.current    = null;
    lastCueAt.current   = 0;
    lastCueText.current = '';

    setStatusText('校准中，请站稳 2 秒…');
    setCurrentTip('已启动。把手机放进衬衫口袋或夹在腰带上，站好球位保持静止 2 秒完成校准。');

    Gyroscope.setUpdateInterval(50); // 20 Hz
    gyroSub.current = Gyroscope.addListener(handleGyro);

    clockTimer.current = setInterval(() => {
      if (!sessionStart.current) return;
      const secs = Math.floor((Date.now() - sessionStart.current) / 1000);
      const mm   = String(Math.floor(secs / 60)).padStart(2, '0');
      const ss   = String(secs % 60).padStart(2, '0');
      setClock(`${mm}:${ss}`);
    }, 500);
  }, [camPerm, requestCamPerm, handleGyro]);

  const stopSession = useCallback(() => {
    setRunning(false);
    runningRef.current = false;
    gyroSub.current?.remove();
    gyroSub.current = null;
    clearInterval(clockTimer.current);
    Speech.stop();
    phaseRef.current = 'idle';
    setPhase('idle');
    setStatusText('已暂停');
  }, []);

  const recalibrate = useCallback(() => {
    if (!runningRef.current) return;
    phaseRef.current   = 'calibrating';
    setPhase('calibrating');
    quietStart.current = null;
    samplesRef.current = [];
    swingRef.current   = null;
    setStatusText('重新校准中…');
    setCurrentTip('已重新校准。站好球位，保持静止 2 秒。');
  }, []);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      gyroSub.current?.remove();
      clearInterval(clockTimer.current);
    };
  }, []);

  // ── Phase indicator color ─────────────────────────────────────────────────
  const phaseColor = { idle: C.muted, calibrating: C.accent2, ready: C.accent, swinging: C.blue }[phase] ?? C.muted;

  // ── Render ────────────────────────────────────────────────────────────────
  return (
    <SafeAreaView style={s.root}>
      <StatusBar style="light" />

      {/* Top bar */}
      <View style={s.topBar}>
        <View style={s.brand}>
          <View style={s.brandMark}>
            <Text style={s.brandMarkText}>LC</Text>
          </View>
          <View>
            <Text style={s.brandName}>LoopCoach</Text>
            <Text style={s.brandSub}>高尔夫实时耳机教练</Text>
          </View>
        </View>
        <View style={[s.pill, { borderColor: phaseColor + '55' }]}>
          <Text style={[s.pillText, { color: phaseColor }]}>{statusText}</Text>
        </View>
      </View>

      {/* Camera preview */}
      <View style={s.cameraBox}>
        {camPerm?.granted ? (
          <CameraView style={StyleSheet.absoluteFill} facing="front" />
        ) : (
          <View style={s.cameraEmpty}>
            <Text style={s.cameraIcon}>🏌️</Text>
            <Text style={s.cameraTitle}>把手机放进口袋或夹在腰带上</Text>
            <Text style={s.cameraBody}>
              用陀螺仪检测挥杆动作，无需摄像头也能分析节奏、稳定性和幅度。
              {'\n\n'}按"开始实时指导"后授权摄像头，或直接放口袋使用。
            </Text>
          </View>
        )}

        {/* Metrics overlay */}
        <View style={s.metricRow}>
          {[
            { label: '节奏', value: tempoDisp },
            { label: '稳定', value: stabilityDisp },
            { label: '幅度', value: rangeDisp },
          ].map(m => (
            <View key={m.label} style={s.metric}>
              <Text style={s.metricLabel}>{m.label}</Text>
              <Text style={s.metricValue}>{m.value}</Text>
            </View>
          ))}
        </View>
      </View>

      {/* Controls */}
      <View style={s.controlRow}>
        <TouchableOpacity
          style={[s.btnPrimary, running && s.btnStop]}
          onPress={running ? stopSession : startSession}
          activeOpacity={0.8}
        >
          <Text style={s.btnPrimaryText}>{running ? '■  停止指导' : '▶  开始实时指导'}</Text>
        </TouchableOpacity>
        <TouchableOpacity
          style={s.btnIcon}
          onPress={() => { const v = !muted; setMuted(v); mutedRef.current = v; if (!v) speak('语音提示已打开。', true); }}
          activeOpacity={0.7}
        >
          <Text style={s.btnIconText}>{muted ? '🔇' : '🔊'}</Text>
        </TouchableOpacity>
        <TouchableOpacity style={s.btnIcon} onPress={recalibrate} activeOpacity={0.7}>
          <Text style={s.btnIconText}>◎</Text>
        </TouchableOpacity>
      </View>

      {/* Coach board */}
      <ScrollView style={s.board} showsVerticalScrollIndicator={false}>

        {/* Current tip */}
        <View style={[s.card, s.tipCard]}>
          <Text style={s.eyebrow}>当前提示</Text>
          <Text style={s.tipText}>{currentTip}</Text>
        </View>

        {/* Mode */}
        <View style={s.card}>
          <View style={s.cardHeader}>
            <Text style={s.cardTitle}>训练模式</Text>
            <Text style={s.cardVal}>{MODES[mode]}</Text>
          </View>
          <View style={s.segRow}>
            {Object.entries(MODES).map(([key, label]) => (
              <TouchableOpacity
                key={key}
                style={[s.seg, mode === key && s.segActive]}
                onPress={() => { setMode(key); modeRef.current = key; }}
                activeOpacity={0.7}
              >
                <Text style={[s.segText, mode === key && s.segTextActive]}>
                  {label.slice(0, 2)}
                </Text>
              </TouchableOpacity>
            ))}
          </View>
        </View>

        {/* Strictness */}
        <View style={s.card}>
          <View style={s.cardHeader}>
            <Text style={s.cardTitle}>反馈强度</Text>
            <Text style={s.cardVal}>{STRICTNESS[strictness].label}</Text>
          </View>
          <View style={s.segRow}>
            {[1, 2, 3].map(v => (
              <TouchableOpacity
                key={v}
                style={[s.seg, strictness === v && s.segStrictActive]}
                onPress={() => { setStrictness(v); strictRef.current = v; }}
                activeOpacity={0.7}
              >
                <Text style={[s.segText, strictness === v && { color: C.accent }]}>
                  {STRICTNESS[v].label}
                </Text>
              </TouchableOpacity>
            ))}
          </View>
        </View>

        {/* Session stats */}
        <View style={s.card}>
          <View style={s.cardHeader}>
            <Text style={s.cardTitle}>本次练习</Text>
            <Text style={s.cardVal}>{clock}</Text>
          </View>
          <View style={s.statsGrid}>
            {[
              { label: '挥杆', value: swingCount },
              { label: '提示', value: cueCount },
              { label: '最佳节奏', value: bestTempo ?? '--' },
              { label: '一致性', value: consistencyAvg != null ? String(consistencyAvg) : '--' },
            ].map(stat => (
              <View key={stat.label} style={s.stat}>
                <Text style={s.statLabel}>{stat.label}</Text>
                <Text style={s.statValue}>{stat.value}</Text>
              </View>
            ))}
          </View>
        </View>

        {/* Cue log */}
        {cueLog.length > 0 && (
          <View style={s.card}>
            <View style={s.cardHeader}>
              <Text style={s.cardTitle}>提示记录</Text>
              <TouchableOpacity onPress={() => setCueLog([])}>
                <Text style={s.textBtn}>清空</Text>
              </TouchableOpacity>
            </View>
            {cueLog.slice(0, 8).map(cue => (
              <View key={cue.id} style={s.cueItem}>
                <Text style={s.cueTime}>{cue.time}</Text>
                <Text style={s.cueText}>{cue.text}</Text>
              </View>
            ))}
          </View>
        )}

        <View style={{ height: 32 }} />
      </ScrollView>
    </SafeAreaView>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────
const CAMERA_H = SCREEN_H * 0.32;

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: C.bg },

  // Top bar
  topBar: {
    flexDirection: 'row', alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14, paddingVertical: 10,
  },
  brand: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  brandMark: {
    width: 38, height: 38, borderRadius: 8,
    backgroundColor: C.accent,
    justifyContent: 'center', alignItems: 'center',
  },
  brandMarkText: { color: '#062017', fontWeight: '900', fontSize: 13 },
  brandName: { color: C.text, fontWeight: '800', fontSize: 17, lineHeight: 21 },
  brandSub:  { color: C.muted, fontSize: 11 },
  pill: {
    borderWidth: 1, borderRadius: 999,
    paddingHorizontal: 10, paddingVertical: 5,
    backgroundColor: 'rgba(15,23,42,0.5)',
    maxWidth: 160,
  },
  pillText: { fontSize: 11, flexShrink: 1 },

  // Camera
  cameraBox: {
    height: CAMERA_H,
    backgroundColor: '#020617',
    borderColor: C.line, borderWidth: 1,
    marginHorizontal: 10, borderRadius: 10,
    overflow: 'hidden',
  },
  cameraEmpty: {
    flex: 1, justifyContent: 'center', alignItems: 'center',
    padding: 24, gap: 8,
  },
  cameraIcon:  { fontSize: 44, marginBottom: 4 },
  cameraTitle: { color: C.text, fontSize: 16, fontWeight: '700', textAlign: 'center' },
  cameraBody:  { color: C.muted, fontSize: 12, textAlign: 'center', lineHeight: 18 },
  metricRow: {
    position: 'absolute', bottom: 10, left: 10, right: 10,
    flexDirection: 'row', gap: 6,
  },
  metric: {
    flex: 1, padding: 9,
    backgroundColor: 'rgba(15,23,42,0.82)',
    borderWidth: 1, borderColor: C.line, borderRadius: 8,
  },
  metricLabel: { color: C.muted, fontSize: 10 },
  metricValue: { color: C.text, fontSize: 18, fontWeight: '700', marginTop: 1 },

  // Controls
  controlRow: {
    flexDirection: 'row', alignItems: 'center',
    paddingHorizontal: 10, paddingVertical: 8, gap: 8,
  },
  btnPrimary: {
    flex: 1, height: 52,
    backgroundColor: C.accent, borderRadius: 9,
    justifyContent: 'center', alignItems: 'center',
  },
  btnStop:        { backgroundColor: C.danger },
  btnPrimaryText: { color: '#062017', fontWeight: '900', fontSize: 16 },
  btnIcon: {
    width: 52, height: 52,
    backgroundColor: 'rgba(15,23,42,0.92)',
    borderWidth: 1, borderColor: C.line,
    borderRadius: 9, justifyContent: 'center', alignItems: 'center',
  },
  btnIconText: { fontSize: 22 },

  // Board
  board: { flex: 1, paddingHorizontal: 10 },
  card: {
    backgroundColor: C.panel,
    borderWidth: 1, borderColor: C.line,
    borderRadius: 10, padding: 14, marginBottom: 10,
  },
  tipCard:  { borderColor: 'rgba(48,213,168,0.32)' },
  eyebrow:  { color: C.muted, fontSize: 11, marginBottom: 5 },
  tipText:  { color: C.text, fontSize: 16, lineHeight: 24 },
  cardHeader: {
    flexDirection: 'row', justifyContent: 'space-between',
    alignItems: 'center', marginBottom: 10,
  },
  cardTitle: { color: C.text, fontSize: 14, fontWeight: '700' },
  cardVal:   { color: C.accent2, fontWeight: '700', fontSize: 13 },

  // Segmented controls
  segRow: { flexDirection: 'row', gap: 6 },
  seg: {
    flex: 1, height: 42,
    backgroundColor: 'rgba(15,23,42,0.92)',
    borderWidth: 1, borderColor: C.line, borderRadius: 8,
    justifyContent: 'center', alignItems: 'center',
  },
  segActive: {
    backgroundColor: 'rgba(96,165,250,0.2)',
    borderColor: 'rgba(96,165,250,0.55)',
  },
  segStrictActive: {
    backgroundColor: 'rgba(48,213,168,0.12)',
    borderColor: 'rgba(48,213,168,0.4)',
  },
  segText:       { color: C.muted, fontSize: 13 },
  segTextActive: { color: C.text },

  // Stats grid
  statsGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  stat: {
    width: '47%',
    backgroundColor: 'rgba(2,6,23,0.4)',
    borderWidth: 1, borderColor: C.line,
    borderRadius: 8, padding: 11,
  },
  statLabel: { color: C.muted, fontSize: 11 },
  statValue: { color: C.text, fontSize: 20, fontWeight: '700', marginTop: 2 },

  // Cue log
  textBtn:  { color: C.soft, fontSize: 12 },
  cueItem: {
    borderLeftWidth: 3, borderLeftColor: C.accent,
    backgroundColor: 'rgba(2,6,23,0.35)',
    borderRadius: 6, padding: 9, marginBottom: 7,
  },
  cueTime: { color: C.muted, fontSize: 10, marginBottom: 2 },
  cueText: { color: C.soft, fontSize: 13, lineHeight: 19 },
});
