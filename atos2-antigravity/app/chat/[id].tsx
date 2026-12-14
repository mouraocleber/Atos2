import React, { useState, useRef, useEffect, useCallback, useMemo } from 'react';
import {
  View, Text, StyleSheet, TextInput, TouchableOpacity, FlatList,
  KeyboardAvoidingView, Platform, Image, Modal, Alert, ActivityIndicator,
  Animated, Pressable, Linking, PermissionsAndroid
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useLocalSearchParams, router } from 'expo-router';
import { Feather } from '@expo/vector-icons';
import { Colors, Spacing, FontSize, BorderRadius } from '../../constants/theme';
import { useAuth } from '../../contexts/AuthContext';
import { useSocket } from '../../contexts/SocketContext';
import * as ImagePicker from 'expo-image-picker';
import * as DocumentPicker from 'expo-document-picker';
import { useAudioPlayer, useAudioRecorder, AudioModule, RecordingPresets } from 'expo-audio';
import { WebView } from 'react-native-webview';
import DateTimePicker from '@react-native-community/datetimepicker';
import { Paths, File } from 'expo-file-system';
import { Camera } from 'expo-camera';
import * as Location from 'expo-location';
import { getWebRtcHtml } from '../../services/webrtcHtml';
import { useVideoPlayer, VideoView } from 'expo-video';
import { ringtoneService } from '../../services/RingtoneService';
import { liveTranslationService, translateText } from '../../services/LiveTranslationService';
import { getSubscriptionStatus, reportAudioTranslationUsage } from '../../services/subscription';

import * as Clipboard from 'expo-clipboard';
import SendChargeChatModal from '../../components/SendChargeChatModal';
import { getConversation, sendMessage, deleteMessage } from '../../services/chat';
import api, { SERVER_URL } from '../../services/api';
import { useLocalization } from '../../contexts/LocalizationContext';

// Base da URL do servidor (sem /api) para exibir arquivos de mídia e sockets
const SERVER_MEDIA_BASE = SERVER_URL;

import { getCachedMedia } from '../../services/MediaCacheService';
import CachedImage from '../../components/CachedImage';
import InviteRoleModal from '../../components/InviteRoleModal';
import RoomInviteModal from '../../components/RoomInviteModal';
import { MemberRole, inviteUserToRoom, getRoomDetails } from '../../services/group';

interface ChatVideoPlayerProps {
  url: string;
}

function ChatVideoPlayer({ url }: ChatVideoPlayerProps) {
  const [cachedUrl, setCachedUrl] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    getCachedMedia(url).then((cUrl) => {
      if (active) {
        setCachedUrl(cUrl || url);
      }
    });
    return () => {
      active = false;
    };
  }, [url]);

  if (!cachedUrl) {
    return (
      <View style={[styles.mediaVideo, { justifyContent: 'center', alignItems: 'center', backgroundColor: '#000' }]}>
        <ActivityIndicator color={Colors.primary} size="small" />
      </View>
    );
  }

  return <ActualVideoPlayer videoUrl={cachedUrl} />;
}

function ActualVideoPlayer({ videoUrl }: { videoUrl: string }) {
  const player = useVideoPlayer(videoUrl, (p) => {
    p.muted = true;
    p.loop = true;
    p.play();
  });

  return (
    <VideoView
      style={styles.mediaVideo}
      player={player}
      nativeControls={false}
    />
  );
}

function ActualFullscreenVideoPlayer({ videoUrl }: { videoUrl: string }) {
  const player = useVideoPlayer(videoUrl, (p) => {
    p.muted = false;
    p.play();
  });

  return (
    <VideoView
      style={{ width: '100%', height: '80%' }}
      player={player}
      nativeControls={true}
      contentFit="contain"
    />
  );
}

interface Message {
  id: string;
  senderId: string;
  content: string;
  translatedContent?: string;
  translatedLanguage?: string;
  type: 'TEXT' | 'IMAGE' | 'AUDIO' | 'VIDEO' | 'FILE' | 'LOCATION';
  status: 'SENT' | 'DELIVERED' | 'READ';
  mediaUrl?: string;
  media_url?: string;
  createdAt: string;
  senderVoiceGender?: 'male' | 'female' | string;
}

export default function ChatRoomScreen() {
  const { id, name, status, autoAcceptCall, profileImage, isRoom, roomType } = useLocalSearchParams();
  const { user, loading: authLoading } = useAuth();
  const { socket } = useSocket();   // Socket global — conectado desde o login
  const { language } = useLocalization();

  // Modal de Convite de Contatos para Grupo/Palestra
  const [roomInviteModalVisible, setRoomInviteModalVisible] = useState(false);
  const [inviteModalVisible, setInviteModalVisible] = useState(false);
  const [targetUserToInvite, setTargetUserToInvite] = useState<{ id: string; name: string }>({ id: '', name: '' });

  const [inputValue, setInputValue] = useState('');
  const [messages, setMessages] = useState<Message[]>([]);
  const [selectedMessage, setSelectedMessage] = useState<string | null>(null);
  const [showMediaMenu, setShowMediaMenu] = useState(false);
  const [fullscreenImage, setFullscreenImage] = useState<string | null>(null);
  const [fullscreenVideo, setFullscreenVideo] = useState<string | null>(null);
  const [isSending, setIsSending] = useState(false);
  const [chargeModalVisible, setChargeModalVisible] = useState(false);

  // Call / VoIP Modal & Moderation
  const [headerMenuVisible, setHeaderMenuVisible] = useState(false);
  const [videoCallMode, setVideoCallMode] = useState<'video' | 'audio' | null>(null);

  // Schedule Message
  const [scheduleModalVisible, setScheduleModalVisible] = useState(false);
  const [scheduleDateObj, setScheduleDateObj] = useState<Date | null>(null);
  const [showDatePicker, setShowDatePicker] = useState(false);
  const [showTimePicker, setShowTimePicker] = useState(false);

  // Áudio — preset otimizado para voz (16kHz mono ~32kbps): arquivos ~70% menores e envio/STT muito mais rápidos
  const VOICE_RECORDING_OPTIONS = useMemo(() => ({
    ...RecordingPresets.HIGH_QUALITY,
    sampleRate: 16000,
    numberOfChannels: 1,
    bitRate: 32000,
    android: {
      ...(RecordingPresets.HIGH_QUALITY as any)?.android,
      sampleRate: 16000,
      numberOfChannels: 1,
      bitRate: 32000,
    },
    ios: {
      ...(RecordingPresets.HIGH_QUALITY as any)?.ios,
      sampleRate: 16000,
      numberOfChannels: 1,
      bitRate: 32000,
    },
  }), []);
  const audioRecorder = useAudioRecorder(VOICE_RECORDING_OPTIONS);
  const [isRecording, setIsRecording] = useState(false);
  const [recordingSeconds, setRecordingSeconds] = useState(0);
  const recordingTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const recordingStartMsRef = useRef<number>(0);
  const hasMicPermissionRef = useRef(false);
  const audioRemainingRef = useRef<number | null>(null);
  const voipQuotaAlertedRef = useRef(false);
  const lastVoipQuotaAtRef = useRef<number>(0);
  const [playingAudioId, setPlayingAudioId] = useState<string | null>(null);
  const [playingTtsId, setPlayingTtsId] = useState<string | null>(null);
  const soundRef = useRef<any | null>(null);

  // Call modal state — UI nativa em vez de Jitsi
  const [callModalVisible, setCallModalVisible] = useState(false);
  const [callType, setCallType] = useState<'audio' | 'video'>('audio');
  const [callStatus, setCallStatus] = useState<'calling' | 'in-call' | 'ended'>('calling');
  const [callDirection, setCallDirection] = useState<'outgoing' | 'incoming'>('outgoing');
  const [callerName, setCallerName] = useState<string>('');
  const [remoteUserLanguage, setRemoteUserLanguage] = useState<string>('');
  const remoteUserLanguageRef = useRef<string>('');
  const processedTranslationIdsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    remoteUserLanguageRef.current = remoteUserLanguage;
  }, [remoteUserLanguage]);

  // Busca o idioma preferido do contato ao abrir o chat (garante tradução automática mesmo via GlobalCallHandler)
  useEffect(() => {
    if (!id || isRoom === 'true') return;
    api.get(`/users/${id}`)
      .then((res) => {
        const u = res.data?.data?.user || res.data?.data || res.data?.user;
        const lang = u?.preferredLanguage || u?.preferred_language || u?.language;
        if (lang) {
          setRemoteUserLanguage(lang);
          remoteUserLanguageRef.current = lang;
        }
      })
      .catch(() => {});
  }, [id, isRoom]);

  // Tradução dinâmica em tempo real para o idioma nativo de cada participante (Modo Guia)
  const [nativeTranslations, setNativeTranslations] = useState<Record<string, string>>({});

  // Som nativo de RUASH
  const ruashPlayer = useAudioPlayer(require('../../assets/sounds/ruash.wav'));
  const prevMessagesLength = useRef(0);

  // Efeito: cada participante no Modo Guia recebe o texto e áudio traduzidos para seu próprio idioma nativo
  useEffect(() => {
    if (!messages.length) return;
    const myLang = user?.preferredLanguage || (user as any)?.language || language || 'pt-BR';
    const myLangShort = myLang.split('-')[0].toLowerCase();

    messages.forEach(async (msg) => {
      if (msg.senderId === user?.id) return;
      if (!msg.content || msg.content === '[Áudio]' || msg.content === 'Áudio') return;
      if (msg.content.includes('[PAYMENT_REQUEST]')) return;
      if (nativeTranslations[msg.id]) return;

      const existingLang = (msg.translatedLanguage || '').split('-')[0].toLowerCase();
      if (msg.translatedContent && existingLang === myLangShort) {
        return;
      }

      try {
        const translated = await translateText(msg.content, myLang);
        if (translated && translated.trim().toLowerCase() !== msg.content.trim().toLowerCase()) {
          setNativeTranslations(prev => ({ ...prev, [msg.id]: translated }));
        }
      } catch (e) {
        // Fallback silencioso
      }
    });
  }, [messages, user?.preferredLanguage, language]);

  const flatListRef = useRef<FlatList>(null);
  const pulseAnim = useRef(new Animated.Value(1)).current;
  const webViewRef = useRef<WebView>(null);
  const iframeRef = useRef<any>(null);
  const webAudioRef = useRef<any>(null);
  const signalQueueRef = useRef<string[]>([]);
  const isWebViewReadyRef = useRef<boolean>(false);

  // Desbloqueio global de áudio nos navegadores Web no primeiro toque/clique
  useEffect(() => {
    if (Platform.OS !== 'web' || typeof window === 'undefined') return;

    const unlockWebAudio = () => {
      try {
        if ('speechSynthesis' in window && window.speechSynthesis.paused) {
          window.speechSynthesis.resume();
        }
        const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
        if (AudioCtx) {
          const ctx = new AudioCtx();
          if (ctx.state === 'suspended') {
            ctx.resume();
          }
        }
      } catch (_) {}
      window.removeEventListener('click', unlockWebAudio);
      window.removeEventListener('touchstart', unlockWebAudio);
    };

    window.addEventListener('click', unlockWebAudio, { once: true, passive: true });
    window.addEventListener('touchstart', unlockWebAudio, { once: true, passive: true });

    return () => {
      window.removeEventListener('click', unlockWebAudio);
      window.removeEventListener('touchstart', unlockWebAudio);
      if (webAudioRef.current) {
        try { webAudioRef.current.pause(); } catch (_) {}
      }
    };
  }, []);

  const sendToCallBridge = (msg: string) => {
    if (Platform.OS === 'web') {
      try {
        iframeRef.current?.contentWindow?.postMessage(msg, '*');
      } catch (e) {}
    } else {
      try {
        webViewRef.current?.postMessage(msg);
      } catch (e) {}
    }
  };

  const isCallBridgeReady = () => {
    if (Platform.OS === 'web') {
      return isWebViewReadyRef.current && !!iframeRef.current;
    }
    return isWebViewReadyRef.current && !!webViewRef.current;
  };
  const sendOrQueueCallBridge = (msg: string) => {
    if (isCallBridgeReady()) {
      sendToCallBridge(msg);
    } else {
      signalQueueRef.current.push(msg);
    }
  };

  const DEFAULT_ICE_SERVERS = [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'stun:stun2.l.google.com:19302' },
    { urls: 'stun:stun3.l.google.com:19302' },
    { urls: 'stun:stun4.l.google.com:19302' },
    { urls: 'stun:stun.services.mozilla.com:3478' },
    {
      urls: [
        'stun:openrelay.metered.ca:80',
        'turn:openrelay.metered.ca:80',
        'turn:openrelay.metered.ca:80?transport=tcp',
        'turn:openrelay.metered.ca:443',
        'turns:openrelay.metered.ca:443?transport=tcp'
      ],
      username: 'openrelay',
      credential: 'openrelay'
    }
  ];
  const [iceServers, setIceServers] = useState<any[]>(DEFAULT_ICE_SERVERS);

  // Redireciona para login apenas após o término do carregamento da sessão caso não haja usuário
  useEffect(() => {
    if (!authLoading && !user) {
      router.replace({
        pathname: '/(auth)/login',
        params: { redirectUrl: `/chat/${id}?name=${encodeURIComponent(Array.isArray(name) ? name[0] : (name || 'Contato'))}` },
      });
    }
  }, [user, authLoading, id, name]);

  // Estado do Papel do Usuário no Grupo / Palestra (SPEAKER vs LISTENER)
  const [myRole, setMyRole] = useState<MemberRole>('SPEAKER');
  const [roomOwnerId, setRoomOwnerId] = useState<string>('');

  const isRoomBool = isRoom === 'true';

  // Buscar detalhes da sala e carregar o papel do usuário (Palestrante vs Ouvinte)
  useEffect(() => {
    if (isRoomBool && id) {
      getRoomDetails(id as string).then(room => {
        if (room) {
          setRoomOwnerId(room.ownerId || '');
          const isOwner = room.ownerId === user?.id || room.ownerId === 'me';
          if (roomType === 'LECTURE') {
            if (isOwner) {
              setMyRole('SPEAKER');
            } else {
              const members: any[] = room.members || [];
              const myMember = members.find((m: any) => m.userId === user?.id || m.id === user?.id);
              setMyRole(myMember?.role === 'SPEAKER' ? 'SPEAKER' : 'LISTENER');
            }
          } else {
            setMyRole('SPEAKER');
          }
        }
      });
    }
  }, [isRoomBool, id, user?.id, roomType]);

  // Entrada e saída na sala Socket para receber mensagens e tradução coletiva em tempo real
  useEffect(() => {
    if (isRoomBool && socket && id) {
      console.log(`[Group/Lecture Socket] Entrando na sala: room_${id}`);
      socket.emit('joinRoom', `room_${id}`);
      return () => {
        socket.emit('leaveRoom', `room_${id}`);
      };
    }
  }, [isRoomBool, socket, id]);

  const requestCallPermissions = async (type: 'audio' | 'video') => {
    if (Platform.OS === 'web') {
      return true;
    }
    try {
      if (Platform.OS === 'android') {
        const audioRes = await PermissionsAndroid.request(
          PermissionsAndroid.PERMISSIONS.RECORD_AUDIO,
          {
            title: 'Permissão de Microfone',
            message: 'O Atos2 precisa de acesso ao microfone para a chamada.',
            buttonPositive: 'Permitir',
          }
        );
        if (audioRes !== PermissionsAndroid.RESULTS.GRANTED) {
          Alert.alert('Microfone necessário', 'Você precisa permitir o acesso ao microfone para participar da chamada.');
          return false;
        }

        if (type === 'video') {
          const cameraRes = await PermissionsAndroid.request(
            PermissionsAndroid.PERMISSIONS.CAMERA,
            {
              title: 'Permissão de Câmera',
              message: 'O Atos2 precisa de acesso à câmera para chamadas de vídeo.',
              buttonPositive: 'Permitir',
            }
          );
          if (cameraRes !== PermissionsAndroid.RESULTS.GRANTED) {
            Alert.alert('Câmera necessária', 'Você precisa permitir o acesso à câmera para chamadas de vídeo.');
            return false;
          }
        }
        return true;
      }

      // iOS
      const audioPerm = await AudioModule.requestRecordingPermissionsAsync();
      if (!audioPerm.granted) {
        Alert.alert('Microfone necessário', 'Você precisa permitir o acesso ao microfone para fazer ligações.');
        return false;
      }
      if (type === 'video') {
        const cameraPerm = await Camera.requestCameraPermissionsAsync();
        if (!cameraPerm.granted) {
          Alert.alert('Câmera necessária', 'Você precisa permitir o acesso à câmera para fazer chamadas de vídeo.');
          return false;
        }
      }
      return true;
    } catch (error) {
      console.error('Erro ao pedir permissões de chamada:', error);
      return false;
    }
  };

  const fetchIceServers = async () => {
    try {
      const { data } = await api.get('/calls/ice-servers');
      if (data && data.success && data.data && data.data.iceServers) {
        setIceServers(data.data.iceServers);
        return data.data.iceServers;
      }
    } catch (e) {
      console.warn('Erro ao obter ICE servers, usando fallback:', e);
    }
    const fallback = [
      { urls: 'stun:stun.l.google.com:19302' },
      { urls: 'stun:stun1.l.google.com:19302' },
      { urls: 'stun:stun2.l.google.com:19302' }
    ];
    setIceServers(fallback);
    return fallback;
  };

  // Lógica de disparo do SOM
  useEffect(() => {
    if (messages.length > prevMessagesLength.current) {
      const lastMsg = messages[messages.length - 1];
      const isMe = lastMsg?.senderId === user?.id || (lastMsg as any)?.sender_id === user?.id;
      
      if (!isMe && prevMessagesLength.current > 0) {
        try {
          ruashPlayer?.play();
        } catch(e) {
          console.log("Erro ao tocar ruash:", e);
        }
      }
      prevMessagesLength.current = messages.length;
    }
  }, [messages, user]);

  // Pulso animado no botão de gravação
  useEffect(() => {
    if (isRecording) {
      Animated.loop(
        Animated.sequence([
          Animated.timing(pulseAnim, { toValue: 1.3, duration: 600, useNativeDriver: true }),
          Animated.timing(pulseAnim, { toValue: 1, duration: 600, useNativeDriver: true }),
        ])
      ).start();
    } else {
      pulseAnim.setValue(1);
    }
  }, [isRecording]);

  // Normaliza campos snake_case do banco para camelCase
  const normalizeMessage = (msg: any): Message => ({
    id: msg.id,
    senderId: msg.senderId || msg.sender_id || '',
    content: msg.content || '',
    translatedContent: msg.translatedContent || msg.translated_content || undefined,
    translatedLanguage: msg.translatedLanguage || msg.translated_language || undefined,
    type: msg.type || 'TEXT',
    status: msg.status || 'SENT',
    mediaUrl: msg.mediaUrl || msg.media_url || undefined,
    createdAt: msg.createdAt || msg.created_at || new Date().toISOString(),
    senderVoiceGender: msg.senderVoiceGender || msg.sender_voice_gender || 'male',
  });

  const loadLiveMessages = useCallback(async (forceScroll = false) => {
    try {
      const data = await getConversation(id as string, 200, 0);
      const raw: any[] = data.data || [];
      const newMessages: Message[] = raw.map(normalizeMessage);
      setMessages(prev => {
        const scrollNeeded = forceScroll || newMessages.length !== prev.filter(m => !m.id.startsWith('temp_')).length;
        if (scrollNeeded) {
          setTimeout(() => flatListRef.current?.scrollToEnd({ animated: true }), 300);
        }
        return newMessages;
      });
    } catch (err) {
      console.log('Error loading messages', err);
    }
  }, [id]);

  const socketRef = useRef<any | null>(null);

  // Sincroniza socketRef com o socket global do SocketContext
  useEffect(() => {
    socketRef.current = socket;
  }, [socket]);

  // Auto-aceita chamada se recebeu o parâmetro (vindo do GlobalCallHandler)
  useEffect(() => {
    if (!autoAcceptCall || !socket || !id) return;
    const typeVal = autoAcceptCall as 'audio' | 'video';

    const autoAccept = async () => {
      const granted = await requestCallPermissions(typeVal);
      if (!granted) {
        // Envia hangUp se as permissões forem negadas para rejeitar a chamada
        socket.emit('hangUp', { to: id, from: user?.id });
        return;
      }
      await fetchIceServers();
      setCallDirection('incoming');
      setCallType(typeVal);
      setCallStatus('in-call');
      setCallModalVisible(true);
      const myLang = user?.preferredLanguage || (user as any)?.language || language || 'pt-BR';
      socket.emit('callAccepted', { to: id, from: user?.id, remoteLanguage: myLang });
    };

    autoAccept();
  }, [autoAcceptCall, socket, id, user?.id, user?.preferredLanguage, language]);

  useEffect(() => {
    loadLiveMessages(true);

    // Polling contínuo de contingência a cada 12 segundos (WebSocket já entrega em tempo real; reduz 70% das requisições)
    const syncInterval = setInterval(() => {
      loadLiveMessages(false);
    }, 12000);

    if (!socket) {
      return () => {
        clearInterval(syncInterval);
      };
    }

    const handleNewMessage = (incoming: any) => {
      const newMsg = normalizeMessage(incoming);
      // Filtro preciso: na sala verifica o roomId; no 1-a-1 verifica o sender/recipient
      const isThisConversation = isRoomBool
        ? ((incoming.roomId || incoming.room_id || incoming.recipientId || incoming.recipient_id || (newMsg as any).recipientId) === (id as string))
        : (newMsg.senderId === (id as string) ||
          (newMsg.senderId === user?.id &&
            ((incoming.recipientId || incoming.recipient_id) === (id as string))));

      if (!isThisConversation) return;

      setMessages(prev => {
        if (prev.some(m => m.id === newMsg.id)) return prev;
        // Substitui temp message do próprio remetente pelo real
        if (newMsg.senderId === user?.id) {
          const tempIdx = prev.findIndex(
            m => m.id.startsWith('temp_') && m.content === newMsg.content
          );
          if (tempIdx !== -1) {
            const updated = [...prev];
            updated[tempIdx] = newMsg;
            setTimeout(() => flatListRef.current?.scrollToEnd({ animated: true }), 100);
            return updated;
          }
        }
        const out = [...prev, newMsg];
        setTimeout(() => flatListRef.current?.scrollToEnd({ animated: true }), 100);
        return out;
      });

      // Modo Guia: Reprodução instantânea do áudio no idioma nativo do participante
      if (newMsg.senderId !== user?.id && newMsg.type === 'AUDIO') {
        const myNativeLang = user?.preferredLanguage || (user as any)?.language || language || 'pt-BR';
        const senderGender = newMsg.senderVoiceGender || (incoming as any).senderVoiceGender || 'male';

        const autoPlayIncomingAudio = async () => {
          const myShort = myNativeLang.split('-')[0].toLowerCase();
          const targetAudio = newMsg.mediaUrl || (newMsg as any).media_url;

          // Se remetente e destinatário falam o mesmo idioma base (ex: Cleber pt-BR e Visitante pt-BR):
          // O visitante ouve diretamente a voz gravada original do usuário!
          const senderLang = ((newMsg as any).senderLanguage || (newMsg as any).language || 'pt').split('-')[0].toLowerCase();
          const isSameLanguage = senderLang === myShort;

          let textToSpeak = newMsg.translatedContent;
          const msgTransLang = (newMsg.translatedLanguage || '').split('-')[0].toLowerCase();

          if (!isSameLanguage && (!textToSpeak || msgTransLang !== myShort)) {
            if (newMsg.content && newMsg.content !== '[Áudio]' && newMsg.content !== 'Áudio') {
              try {
                textToSpeak = await translateText(newMsg.content, myNativeLang);
                if (textToSpeak) {
                  setNativeTranslations(prev => ({ ...prev, [newMsg.id]: textToSpeak! }));
                }
              } catch (e) {
                textToSpeak = newMsg.content;
              }
            }
          }

          const hasValidTranslation = !isSameLanguage && textToSpeak &&
            textToSpeak !== '[Áudio]' && textToSpeak !== 'Áudio' &&
            textToSpeak !== '[Audio]' && textToSpeak !== 'Audio';

          if (hasValidTranslation && textToSpeak) {
            console.log(`[Modo Guia] Reproduzindo áudio traduzido automaticamente em ${myNativeLang}: "${textToSpeak}"`);
            playTranslatedAudioTts(textToSpeak, myNativeLang, senderGender);
          } else {
            if (targetAudio) {
              console.log(`[Modo Guia] Reproduzindo áudio gravado original: "${targetAudio}"`);
              playAudio(newMsg.id || '', targetAudio);
            }
          }
        };

        setTimeout(autoPlayIncomingAudio, 400);
      }
    };

    const handleStatusUpdate = (data: { messageId: string, status: 'DELIVERED' | 'READ' }) => {
      setMessages(prev => prev.map(m => m.id === data.messageId ? { ...m, status: data.status } : m));
    };

    const handleCallUser = (data: { from: string, fromName: string, type: 'audio'|'video', callerLanguage?: string }) => {
      setCallDirection('incoming');
      setCallerName(data.fromName || 'Alguém');
      setCallType(data.type);
      ringtoneService.startIncomingRingtone();
      if (data.callerLanguage) {
        setRemoteUserLanguage(data.callerLanguage);
        remoteUserLanguageRef.current = data.callerLanguage;
        sendOrQueueCallBridge(JSON.stringify({
          type: 'signal',
          signal: { type: 'set_remote_language', remoteLanguage: data.callerLanguage }
        }));
      }
      setCallStatus('calling');
      setCallModalVisible(true);
    };

    const handleCallAccepted = async (data?: { remoteLanguage?: string }) => {
      ringtoneService.stopRingtone();
      ringtoneService.configureVoipAudioMode();
      if (data?.remoteLanguage) {
        setRemoteUserLanguage(data.remoteLanguage);
        remoteUserLanguageRef.current = data.remoteLanguage;
        sendOrQueueCallBridge(JSON.stringify({
          type: 'signal',
          signal: { type: 'set_remote_language', remoteLanguage: data.remoteLanguage }
        }));
      }
      await fetchIceServers();
      setCallStatus('in-call');
    };

    const handleHangUp = () => {
      ringtoneService.stopRingtone();
      setCallStatus('ended');
      sendToCallBridge(JSON.stringify({
        type: 'hangup'
      }));
      setTimeout(() => setCallModalVisible(false), 2000);
    };

    const handleWebRtcSignal = (data: { from: string, signal: any }) => {
      if (data.signal?.type === 'set_remote_language' && data.signal?.remoteLanguage) {
        setRemoteUserLanguage(data.signal.remoteLanguage);
        remoteUserLanguageRef.current = data.signal.remoteLanguage;
      }
      if (data.signal?.type === 'play_translated_audio') {
        handleWebRtcPlayTranslatedAudio(data.signal);
        return;
      }
      if (data.signal?.type === 'translation_caption') {
        handleWebRtcTranslationCaption(data.signal);
        return;
      }
      const msg = JSON.stringify({
        type: 'signal',
        signal: data.signal
      });
      sendOrQueueCallBridge(msg);
    };

    const handleWebRtcTranslationCaption = (data: { txId?: string, speakerName?: string, speakerFlag?: string, speakerLanguage?: string, originalText: string, translatedText: string, roomId?: string }) => {
      if (data.txId) {
        const capKey = `cap_${data.txId}`;
        if (processedTranslationIdsRef.current.has(capKey)) return;
        processedTranslationIdsRef.current.add(capKey);
      }
      const msg = JSON.stringify({
        type: 'signal',
        signal: {
          type: 'translation_caption',
          speakerName: data.speakerName,
          speakerFlag: data.speakerFlag,
          speakerLanguage: data.speakerLanguage,
          originalText: data.originalText,
          translatedText: data.translatedText,
          roomId: data.roomId
        }
      });
      sendOrQueueCallBridge(msg);
    };

    const handleWebRtcPlayTranslatedAudio = async (data: { txId?: string; audioUrl: string; translatedText?: string; targetLanguage?: string; language?: string; gender?: 'male' | 'female'; originalText?: string }) => {
      if (data.txId) {
        const audKey = `aud_${data.txId}`;
        if (processedTranslationIdsRef.current.has(audKey)) return;
        processedTranslationIdsRef.current.add(audKey);
      }
      const myNativeLang = user?.preferredLanguage || (user as any)?.language || language || 'pt-BR';
      let textToSpeak = data.translatedText || data.originalText;

      // Se a transmissão estiver em outro idioma, traduz para o idioma nativo deste participante
      if (data.originalText && (data.language || 'pt').split('-')[0].toLowerCase() !== myNativeLang.split('-')[0].toLowerCase()) {
        try {
          const t = await translateText(data.originalText, myNativeLang);
          if (t) textToSpeak = t;
        } catch (e) {
          textToSpeak = data.translatedText || data.originalText;
        }
      }

      // No celular nativo (Android/iOS): síntese nativa via expo-speech no idioma nativo do usuário
      if (Platform.OS !== 'web' && textToSpeak) {
        const spoken = liveTranslationService.speakWithNativeTts(
          textToSpeak,
          myNativeLang,
          data.gender || 'male'
        );
        if (spoken) {
          console.log('[VoIP Modo Guia] Tradução reproduzida com sucesso no idioma nativo via expo-speech!');
          return;
        }
      }

      // No Web (ou fallback mobile): reproduz dentro do iframe/WebView da chamada (onde o áudio já foi desbloqueado pelo toque)
      const msg = JSON.stringify({
        type: 'signal',
        signal: {
          type: 'play_translated_audio',
          audioUrl: data.audioUrl,
          translatedText: textToSpeak,
          targetLanguage: myNativeLang,
          gender: data.gender || 'male'
        }
      });
      sendOrQueueCallBridge(msg);
    };

    const handleMessageDeleted = (data: { messageId: string }) => {
      setMessages(prev => prev.filter(m => m.id !== data.messageId));
    };

    socket.on('newMessage', handleNewMessage);
    socket.on('messageStatusUpdate', handleStatusUpdate);
    socket.on('messageDeleted', handleMessageDeleted);
    socket.on('callUser', handleCallUser);
    socket.on('callAccepted', handleCallAccepted);
    socket.on('hangUp', handleHangUp);
    socket.on('webrtcSignal', handleWebRtcSignal);
    socket.on('webrtcTranslationCaption', handleWebRtcTranslationCaption);
    socket.on('webrtcPlayTranslatedAudio', handleWebRtcPlayTranslatedAudio);

    return () => {
      clearInterval(syncInterval);
      socket.off('newMessage', handleNewMessage);
      socket.off('messageStatusUpdate', handleStatusUpdate);
      socket.off('messageDeleted', handleMessageDeleted);
      socket.off('callUser', handleCallUser);
      socket.off('callAccepted', handleCallAccepted);
      socket.off('hangUp', handleHangUp);
      socket.off('webrtcSignal', handleWebRtcSignal);
      socket.off('webrtcTranslationCaption', handleWebRtcTranslationCaption);
      socket.off('webrtcPlayTranslatedAudio', handleWebRtcPlayTranslatedAudio);
    };
  }, [loadLiveMessages, user?.id, id, socket]);

  const currentRoomId = useMemo(() => {
    if (!user?.id || !id) return '';
    return `call_room_${[user.id, id as string].sort().join('_')}`;
  }, [user?.id, id]);

  const handleStartCall = async (mode: 'video' | 'audio') => {
    setHeaderMenuVisible(false);
    const granted = await requestCallPermissions(mode);
    if (!granted) return;

    await fetchIceServers();

    setCallDirection('outgoing');
    setCallType(mode);
    setCallStatus('calling');
    setCallModalVisible(true);
    ringtoneService.startOutgoingRingtone();
    const myLang = user?.preferredLanguage || (user as any)?.language || language || 'pt-BR';
    // Enviar sinal de chamada para o outro usuário via socket (com roomId de sala)
    socketRef.current?.emit('callUser', {
      to: id,
      from: user?.id,
      fromName: user?.name || user?.nickname,
      type: mode,
      callerLanguage: myLang,
      roomId: currentRoomId,
    });
    // Timeout de chamada não atendida
    setTimeout(() => {
      setCallStatus(prev => {
        if (prev === 'calling') {
          ringtoneService.stopRingtone();
          setCallModalVisible(false);
          Alert.alert('Chamada encerrada', `${name} não atendeu.`);
        }
        return prev;
      });
    }, 30000);
  };

  const handleAcceptCall = async () => {
    ringtoneService.stopRingtone();
    const granted = await requestCallPermissions(callType);
    if (!granted) {
      socketRef.current?.emit('hangUp', { to: id, from: user?.id, roomId: currentRoomId });
      return;
    }
    await fetchIceServers();
    ringtoneService.configureVoipAudioMode();
    const myLang = user?.preferredLanguage || (user as any)?.language || language || 'pt-BR';
    socketRef.current?.emit('callAccepted', { to: id, from: user?.id, remoteLanguage: myLang, roomId: currentRoomId });
    setCallStatus('in-call');
  };

  const handleRejectCall = () => {
    isWebViewReadyRef.current = false;
    signalQueueRef.current = [];
    ringtoneService.stopRingtone();
    socketRef.current?.emit('hangUp', { to: id, from: user?.id, roomId: currentRoomId });
    setCallModalVisible(false);
    setCallStatus('ended');
  };

  const handleHangUp = () => {
    isWebViewReadyRef.current = false;
    signalQueueRef.current = [];
    ringtoneService.stopRingtone();
    socketRef.current?.emit('hangUp', { to: id, from: user?.id, roomId: currentRoomId });
    setCallModalVisible(false);
    setCallStatus('ended');
  };

  const handleLocalSpeechRecognized = async (data: { text: string; language?: string; speakerName?: string; speakerFlag?: string }) => {
    if (!data.text || !data.text.trim()) return;

    const sourceLang = (data.language || user?.preferredLanguage || language || 'pt').split('-')[0].toLowerCase();
    const rawRemoteLang = remoteUserLanguageRef.current || remoteUserLanguage || '';
    let targetLang = rawRemoteLang ? rawRemoteLang.split('-')[0].toLowerCase() : '';

    // Se o idioma remoto ainda não chegou ou é igual ao do falante (ex: teste manual com botão IA ligado), traduz pt <-> en
    if (!targetLang || targetLang === sourceLang) {
      targetLang = sourceLang === 'pt' ? 'en' : 'pt';
    }

    let translatedText = data.text;
    if (sourceLang !== targetLang) {
      if (audioRemainingRef.current !== null && audioRemainingRef.current <= 0) {
        if (!voipQuotaAlertedRef.current) {
          voipQuotaAlertedRef.current = true;
          promptAudioQuotaExceeded();
        }
        return;
      }
      try {
        const now = Date.now();
        const estSeconds = lastVoipQuotaAtRef.current
          ? Math.min(10, Math.max(2, Math.round((now - lastVoipQuotaAtRef.current) / 1000)))
          : 4;
        lastVoipQuotaAtRef.current = now;
        const usage = await reportAudioTranslationUsage(estSeconds);
        audioRemainingRef.current = usage.audioSecondsRemaining;
        if (!usage.allowed) {
          if (!voipQuotaAlertedRef.current) {
            voipQuotaAlertedRef.current = true;
            promptAudioQuotaExceeded();
          }
          return;
        }
      } catch (qErr) {
        console.warn('[VoIP Quota] Falha ao contabilizar cota:', qErr);
      }

      try {
        const res = await translateText(data.text, targetLang);
        if (res && res.trim()) {
          translatedText = res.trim();
        }
      } catch (e) {
        console.warn('[VoIP Translation] Error translating spoken text:', e);
      }
    }

    // Detecção dinâmica de timbre de voz (Masculino vs. Feminino) baseada no pitch do falante e cadastro
    const detectedGender: 'male' | 'female' = (user?.voiceGender && user.voiceGender !== 'auto')
      ? user.voiceGender
      : liveTranslationService.detectVoiceGenderFromAudio(data.text, null, user?.voiceGender);
    const audioUrl = liveTranslationService.getTtsAudioUrl(translatedText, targetLang, detectedGender);
    const txId = `${Date.now()}_${Math.random().toString(36).substring(2, 8)}`;

    console.log(`[VoIP Live Translation] (${sourceLang} -> ${targetLang}) "${data.text}" ➔ "${translatedText}" (Timbre: ${detectedGender.toUpperCase()})`);

    const captionPayload = {
      txId,
      to: id,
      roomId: currentRoomId,
      speakerName: data.speakerName || user?.name || user?.nickname || 'Usuário',
      speakerFlag: data.speakerFlag || '🌐',
      speakerLanguage: sourceLang,
      originalText: data.text,
      translatedText: translatedText,
      targetLanguage: targetLang,
      gender: detectedGender,
    };

    const audioPayload = {
      txId,
      to: id,
      roomId: currentRoomId,
      audioUrl: audioUrl,
      originalText: data.text,
      language: sourceLang,
      translatedText: translatedText,
      targetLanguage: targetLang,
      gender: detectedGender,
    };

    // Feedback visual imediato na própria tela do falante (mostra que sua fala foi reconhecida e traduzida)
    sendOrQueueCallBridge(JSON.stringify({
      type: 'signal',
      signal: {
        type: 'translation_caption',
        speakerName: 'Você',
        speakerFlag: captionPayload.speakerFlag,
        speakerLanguage: sourceLang,
        originalText: data.text,
        translatedText: translatedText,
      }
    }));

    // Entrega dupla: eventos dedicados + fallback via webrtcSignal (garante entrega mesmo sem restart do backend)
    socketRef.current?.emit('webrtcTranslationCaption', captionPayload);
    socketRef.current?.emit('webrtcPlayTranslatedAudio', audioPayload);
    socketRef.current?.emit('webrtcSignal', {
      to: id,
      roomId: currentRoomId,
      signal: { type: 'translation_caption', ...captionPayload },
    });
    socketRef.current?.emit('webrtcSignal', {
      to: id,
      roomId: currentRoomId,
      signal: { type: 'play_translated_audio', ...audioPayload },
    });
  };

  
  const handleCallBridgeMessage = (rawMsg: any) => {
    try {
      const data = typeof rawMsg === 'string' ? JSON.parse(rawMsg) : rawMsg;
      if (!data || !data.type) return;

      if (data.type === 'ready' || data.type === 'call_connected') {
        ringtoneService.stopRingtone();
        ringtoneService.configureVoipAudioMode();
        isWebViewReadyRef.current = true;
        // Sincroniza meu idioma com o outro participante assim que a ponte WebRTC fica pronta
        const myLang = user?.preferredLanguage || (user as any)?.language || language || 'pt-BR';
        socketRef.current?.emit('webrtcSignal', {
          to: id,
          roomId: currentRoomId,
          signal: { type: 'set_remote_language', remoteLanguage: myLang },
        });
        if (signalQueueRef.current.length > 0) {
          console.log(`[VoIP Signal Queue] Descarregando ${signalQueueRef.current.length} sinais acumulados...`);
          const queue = [...signalQueueRef.current];
          signalQueueRef.current = [];
          for (const msg of queue) {
            sendToCallBridge(msg);
          }
        }
      } else if (data.type === 'signal') {
        socketRef.current?.emit('webrtcSignal', {
          to: id,
          roomId: currentRoomId,
          signal: data.signal
        });
      } else if (data.type === 'speech_recognized') {
        handleLocalSpeechRecognized(data);
      } else if (data.type === 'audio_chunk') {
        handleLocalAudioChunk(data);
      } else if (data.type === 'hangup') {
        handleHangUp();
      } else if (data.type === 'translation_toggle') {
        socketRef.current?.emit('webrtcTranslationToggle', {
          to: id,
          from: user?.id,
          roomId: currentRoomId,
          enabled: data.enabled,
          language: data.language,
          languageName: data.languageName,
          rateUsdPerMin: data.rateUsdPerMin || 0.30
        });
      } else if (data.type === 'log') {
        console.log('[Call Bridge Log]', data.message);
      }
    } catch (e) {
      console.error('Error in handleCallBridgeMessage:', e);
    }
  };

  const handleCallBridgeMessageRef = useRef(handleCallBridgeMessage);
  handleCallBridgeMessageRef.current = handleCallBridgeMessage;

  useEffect(() => {
    if (Platform.OS !== 'web' || !callModalVisible) return;

    const onWebMessage = (event: MessageEvent) => {
      handleCallBridgeMessageRef.current(event.data);
    };

    window.addEventListener('message', onWebMessage);
    return () => {
      window.removeEventListener('message', onWebMessage);
    };
  }, [callModalVisible]);

  const handleLocalAudioChunk = async (data: { base64Audio: string; mimeType?: string; language?: string; speakerName?: string; speakerFlag?: string }) => {
    if (!data.base64Audio) return;
    try {
      const res = await fetch(data.base64Audio);
      const audioBlob = await res.blob();
      if (!audioBlob || audioBlob.size < 500) return;

      let transcript = '';
      const groqKey = process.env.EXPO_PUBLIC_GROQ_API_KEY || '';
      const dgKey = process.env.EXPO_PUBLIC_DEEPGRAM_API_KEY || '926986400beb825901c4268a53576ad346931bb9';

      // 1. Tenta transcrição ultrarrápida via Groq Whisper Turbo (Gratuito)
      if (groqKey) {
        try {
          const formData = new FormData();
          formData.append('file', audioBlob as any, 'audio.webm');
          formData.append('model', 'whisper-large-v3-turbo');

          const groqResp = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', {
            method: 'POST',
            headers: {
              'Authorization': `Bearer ${groqKey}`,
            },
            body: formData,
          });

          if (groqResp.ok) {
            const groqData = await groqResp.json();
            transcript = groqData.text?.trim() || '';
          }
        } catch (groqErr) {
          console.warn('[VoIP Groq Chunk] Erro:', groqErr);
        }
      }

      // 2. Fallback Deepgram Nova-2 caso Groq não retorne
      if (!transcript && dgKey) {
        try {
          const dgUrl = 'https://api.deepgram.com/v1/listen?detect_language=true&punctuate=true&model=nova-2';
          const dgResp = await fetch(dgUrl, {
            method: 'POST',
            headers: {
              'Authorization': `Token ${dgKey}`,
              'Content-Type': audioBlob.type || data.mimeType || 'audio/webm',
            },
            body: audioBlob,
          });

          if (dgResp.ok) {
            const dgData = await dgResp.json();
            transcript = dgData.results?.channels?.[0]?.alternatives?.[0]?.transcript?.trim() || '';
          }
        } catch (dgErr) {
          console.warn('[VoIP Deepgram Chunk] Erro:', dgErr);
        }
      }

      if (transcript && transcript.length >= 2) {
        console.log(`[VoIP Live Chunk Recognized] "${transcript}"`);
        handleLocalSpeechRecognized({
          text: transcript,
          language: data.language,
          speakerName: data.speakerName,
          speakerFlag: data.speakerFlag,
        });
      }
    } catch (chunkErr) {
      console.warn('[VoIP handleLocalAudioChunk] Erro geral:', chunkErr);
    }
  };
  
  const handleBlockUser = async () => {
    setHeaderMenuVisible(false);
    Alert.alert('Bloquear', 'Impedir mensagens e ocultar atividades deste contato?', [
      { text: 'Cancelar', style: 'cancel' },
      { text: 'Bloquear', style: 'destructive', onPress: async () => {
         try {
           await api.post('/block', { blockedUserId: id, reason: 'Manual' });
           Alert.alert('Sucesso', 'Usuário bloqueado.');
           router.back();
         } catch(e) { Alert.alert('Erro', 'Não foi possível bloquear.'); }
      }}
    ]);
  };

  const handleReportUser = async () => {
    setHeaderMenuVisible(false);
    Alert.alert('Denunciar', 'Acionar Tribunal Atos2 contra o usuário?', [
       { text: 'Cancelar', style: 'cancel' },
       { text: 'Denunciar Perfil', style: 'destructive', onPress: async () => {
         try {
           await api.post('/reports', { reportedUserId: id, reportType: 'HARASSMENT', description: 'Denúncia de chat' });
           Alert.alert('Denúncia Recebida', 'Equipe Atos2 avaliará esta conta.');
         } catch(e) { Alert.alert('Erro', 'Tente novamente depois.'); }
       }}
    ])
  };

  const handleDeleteMessage = async (messageId: string) => {
    setSelectedMessage(null);
    Alert.alert(
      'Apagar Mensagem',
      'Deseja realmente apagar esta mensagem para todos?',
      [
        { text: 'Cancelar', style: 'cancel' },
        {
          text: 'Apagar',
          style: 'destructive',
          onPress: async () => {
            try {
              const res = await deleteMessage(messageId);
              if (res.success) {
                // Remover localmente imediato
                setMessages(prev => prev.filter(m => m.id !== messageId));
              } else {
                Alert.alert('Erro', res.message || 'Não foi possível apagar a mensagem.');
              }
            } catch (err: any) {
              console.error('Erro ao apagar mensagem:', err);
              const errMsg = err.response?.data?.message || 'Não foi possível apagar a mensagem.';
              Alert.alert('Erro', errMsg);
            }
          }
        }
      ]
    );
  };

  // ─── SEND TEXT ───────────────────────────────────────────────────────────────
  const handleSendText = async () => {
    const textToSend = inputValue.trim();
    if (!textToSend || isSending) return;
    setInputValue('');
    setIsSending(true);

    // Adiciona mensagem localmente para feedback imediato (optimistic update)
    const tempId = 'temp_' + Date.now();
    const tempMsg: Message = {
      id: tempId,
      senderId: user?.id || '',
      content: textToSend,
      type: 'TEXT',
      status: 'SENT',
      createdAt: new Date().toISOString(),
    };
    setMessages(prev => {
      const out = [...prev, tempMsg];
      setTimeout(() => flatListRef.current?.scrollToEnd({ animated: true }), 100);
      return out;
    });

    let scheduledIso: string | undefined;
    if (scheduleDateObj) {
       scheduledIso = scheduleDateObj.toISOString();
    }

    try {
      const result = await sendMessage({ recipientId: id as string, type: 'TEXT', content: textToSend, scheduledAt: scheduledIso });
      setScheduleDateObj(null);

      // Substitui a mensagem temp pela real da resposta REST (não depende do socket)
      const realMsg = result?.data ? normalizeMessage(result.data) : null;
      if (realMsg?.id && !realMsg.id.startsWith('temp_')) {
        setMessages(prev => {
          if (prev.some(m => m.id === realMsg.id)) return prev; // já existe (veio pelo socket)
          return prev.map(m => m.id === tempId ? realMsg : m);
        });
      }

      // Para mensagens agendadas (sem socket), recarregar após delay
      if (scheduledIso) {
        setTimeout(() => loadLiveMessages(false), 800);
      }
    } catch (err: any) {
      console.log('Error sending text', err);
      const errorMsg = err.response?.data?.message || 'Erro de conexão ou serviço indisponível.';
      Alert.alert('Não foi possível enviar', errorMsg);
      // Remove a mensagem temp para não enganar o usuário
      setMessages(prev => prev.filter(m => m.id !== tempId));
      setInputValue(textToSend);
    } finally {
      setIsSending(false);
    }
  };

  // ─── PICK IMAGE ───────────────────────────────────────────────────────────────
  const handlePickImage = async (fromCamera: boolean) => {
    setShowMediaMenu(false);
    try {
      const perm = fromCamera
        ? await ImagePicker.requestCameraPermissionsAsync()
        : await ImagePicker.requestMediaLibraryPermissionsAsync();

      if (!perm.granted) {
        Alert.alert('Permissão negada', 'Precisamos de acesso para continuar.');
        return;
      }

      const result = fromCamera
        ? await ImagePicker.launchCameraAsync({ mediaTypes: ['images'], quality: 0.8 })
        : await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], quality: 0.8 });

      if (!result.canceled && result.assets[0]) {
        const asset = result.assets[0];
        setIsSending(true);
        try {
          await sendMessage({ recipientId: id as string, type: 'IMAGE', content: '' }, asset.uri);
          loadLiveMessages(true);
        } catch (err: any) {
          const errorMsg = err.response?.data?.message || 'Não foi possível enviar a imagem.';
          Alert.alert('Erro no Envio', errorMsg);
        } finally {
          setIsSending(false);
        }
      }
    } catch (err) {
      Alert.alert('Erro', 'Não foi possível abrir a galeria.');
    }
  };

  // ─── PICK VIDEO ───────────────────────────────────────────────────────────────
  const handlePickVideo = async () => {
    setShowMediaMenu(false);
    try {
      const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!perm.granted) {
        Alert.alert('Permissão negada', 'Precisamos de acesso à galeria.');
        return;
      }
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['videos'],
        videoMaxDuration: 60,
      });
      if (!result.canceled && result.assets[0]) {
        const asset = result.assets[0];
        setIsSending(true);
        try {
          await sendMessage({ recipientId: id as string, type: 'VIDEO', content: '' }, asset.uri);
          loadLiveMessages(true);
        } catch (err: any) {
          const errorMsg = err.response?.data?.message || 'Não foi possível enviar o vídeo. Verifique o tamanho (máx. 50MB).';
          Alert.alert('Erro no Envio', errorMsg);
        } finally {
          setIsSending(false);
        }
      }
    } catch (err) {
      Alert.alert('Erro', 'Não foi possível abrir a galeria de vídeos.');
    }
  };

  // ─── PICK FILE ────────────────────────────────────────────────────────────────
  const handlePickFile = async () => {
    setShowMediaMenu(false);
    try {
      const result = await DocumentPicker.getDocumentAsync({
        type: '*/*',
        copyToCacheDirectory: true,
      });

      if (result.canceled || !result.assets || !result.assets[0]) return;

      const asset = result.assets[0];
      const fileName = asset.name || 'arquivo';
      const fileSize = asset.size || 0;

      // Formata o tamanho para exibir no content da mensagem
      const sizeLabel = fileSize < 1024
        ? `${fileSize} B`
        : fileSize < 1048576
        ? `${(fileSize / 1024).toFixed(1)} KB`
        : `${(fileSize / 1048576).toFixed(1)} MB`;

      setIsSending(true);
      try {
        await sendMessage(
          {
            recipientId: id as string,
            type: 'FILE',
            content: JSON.stringify({ fileName, fileSize, sizeLabel }),
          },
          asset.uri
        );
        loadLiveMessages(true);
      } catch (err: any) {
        const errorMsg = err.response?.data?.message || 'Não foi possível enviar o arquivo.';
        Alert.alert('Erro no Envio', errorMsg);
      } finally {
        setIsSending(false);
      }
    } catch (err) {
      Alert.alert('Erro', 'Não foi possível abrir o seletor de arquivos.');
    }
  };

  const handleSendLocation = async () => {
    setShowMediaMenu(false);
    try {
      const { status } = await Location.requestForegroundPermissionsAsync();
      if (status !== 'granted') {
        Alert.alert(
          'Permissão necessária',
          'Precisamos de permissão de localização para que você possa compartilhar onde está com seu contato.'
        );
        return;
      }

      setIsSending(true);

      const loc = await Location.getCurrentPositionAsync({
        accuracy: Location.Accuracy.Balanced,
      });

      let addressStr = `${loc.coords.latitude.toFixed(6)}, ${loc.coords.longitude.toFixed(6)}`;
      try {
        const geocode = await Location.reverseGeocodeAsync({
          latitude: loc.coords.latitude,
          longitude: loc.coords.longitude,
        });

        if (geocode && geocode.length > 0) {
          const item = geocode[0];
          const parts = [
            item.street,
            item.name,
            item.subregion,
            item.city,
            item.region,
          ].filter(Boolean);
          if (parts.length > 0) {
            addressStr = parts.join(', ');
          }
        }
      } catch (err) {
        console.warn('Erro ao obter geocode, enviando coordenadas:', err);
      }

      const locationPayload = {
        latitude: loc.coords.latitude,
        longitude: loc.coords.longitude,
        address: addressStr,
      };

      await sendMessage({
        recipientId: id as string,
        type: 'LOCATION',
        content: JSON.stringify(locationPayload),
      });

      loadLiveMessages(true);
    } catch (e: any) {
      console.error('Erro ao compartilhar localização:', e);
      Alert.alert('Erro', 'Não foi possível obter a sua localização atual.');
    } finally {
      setIsSending(false);
    }
  };

  const handleSendPaymentRequest = async (data: { amount: number; table: string; description: string }) => {
    setChargeModalVisible(false);
    setIsSending(true);

    const checkoutId = Math.random().toString(36).substring(2, 9);
    const merchantName = user?.name || user?.nickname || 'Atendimento';
    const checkoutUrl = `https://atos2.online/checkout?amount=${data.amount.toFixed(2)}&table=${encodeURIComponent(data.table)}&merchant=${encodeURIComponent(merchantName)}&orderId=${checkoutId}`;

    const paymentPayload = {
      isPaymentRequest: true,
      amount: data.amount,
      table: data.table,
      description: data.description,
      merchantName,
      checkoutUrl,
    };

    try {
      await sendMessage({
        recipientId: id as string,
        type: 'TEXT',
        content: `[PAYMENT_REQUEST]${JSON.stringify(paymentPayload)}`,
      });
      loadLiveMessages(true);
    } catch (e: any) {
      console.error('Erro ao enviar cobrança:', e);
      Alert.alert('Erro', 'Não foi possível enviar a cobrança na conversa.');
    } finally {
      setIsSending(false);
    }
  };

  // ─── AUDIO RECORDING ─────────────────────────────────────────────────────────
  const formatRecordingDuration = (totalSecs: number) => {
    const mins = Math.floor(totalSecs / 60).toString().padStart(2, '0');
    const secs = (totalSecs % 60).toString().padStart(2, '0');
    return `${mins}:${secs}`;
  };

  const stopRecordingTimer = () => {
    if (recordingTimerRef.current) {
      clearInterval(recordingTimerRef.current);
      recordingTimerRef.current = null;
    }
  };

  useEffect(() => {
    if (user?.id) {
      getSubscriptionStatus()
        .then((s) => {
          audioRemainingRef.current = s.audioSecondsRemaining;
        })
        .catch(() => {});
    }
  }, [user?.id]);

  const promptAudioQuotaExceeded = () => {
    Alert.alert(
      'Minutos de Tradução Esgotados',
      'Você atingiu o limite mensal de tradução de áudio do seu plano atual. Faça upgrade para continuar traduzindo áudios e ligações.',
      [
        { text: 'Agora não', style: 'cancel' },
        {
          text: 'Ver Planos',
          onPress: () => router.push({ pathname: '/(tabs)/settings', params: { openPlans: 'true' } } as any),
        },
      ]
    );
  };

  useEffect(() => {
    return () => stopRecordingTimer();
  }, []);

  const startRecording = async () => {
    try {
      const myLangShort = (user?.preferredLanguage || (user as any)?.language || language || 'pt').split('-')[0].toLowerCase();
      const targetLang = (remoteUserLanguageRef.current || remoteUserLanguage || myLangShort).split('-')[0].toLowerCase();
      if (myLangShort !== targetLang && audioRemainingRef.current !== null && audioRemainingRef.current <= 0) {
        try {
          const fresh = await getSubscriptionStatus();
          audioRemainingRef.current = fresh.audioSecondsRemaining;
        } catch {}
        if (audioRemainingRef.current !== null && audioRemainingRef.current <= 0) {
          promptAudioQuotaExceeded();
          return;
        }
      }

      // Cacheia permissão já concedida para iniciar gravação sem atraso
      if (!hasMicPermissionRef.current) {
        const perm = await AudioModule.requestRecordingPermissionsAsync();
        if (!perm.granted) {
          Alert.alert('Aviso', 'Permissão de microfone necessária para enviar áudios.');
          return;
        }
        hasMicPermissionRef.current = true;
      }

      await audioRecorder.prepareToRecordAsync();
      audioRecorder.record();
      recordingStartMsRef.current = Date.now();
      setRecordingSeconds(0);
      setIsRecording(true);
      stopRecordingTimer();
      recordingTimerRef.current = setInterval(() => {
        setRecordingSeconds((prev) => prev + 1);
      }, 1000);
    } catch (e) {
      console.error('Erro ao iniciar gravação:', e);
      Alert.alert('Erro', 'Não foi possível iniciar o microfone. Verifique as permissões nas configurações do aparelho.');
    }
  };

  const cancelRecording = async () => {
    if (!isRecording) return;
    stopRecordingTimer();
    setIsRecording(false);
    setRecordingSeconds(0);
    try {
      await audioRecorder.stop();
    } catch (_) {}
  };

  const playTranslatedAudioTts = async (text: string, lang: string, speakerGender?: 'male' | 'female' | 'auto', msgId?: string) => {
    try {
      if (msgId) {
        if (playingTtsId === msgId) {
          setPlayingTtsId(null);
          if (Platform.OS === 'web' && typeof window !== 'undefined' && 'speechSynthesis' in window) {
            try { window.speechSynthesis.cancel(); } catch (_) {}
          }
          if (webAudioRef.current) {
            try { webAudioRef.current.pause(); } catch (_) {}
          }
          return;
        }
        setPlayingTtsId(msgId);
        setTimeout(() => {
          setPlayingTtsId(prev => prev === msgId ? null : prev);
        }, 8000);
      }
      const effectiveLang = lang || user?.preferredLanguage || (user as any)?.language || language || 'pt-BR';
      const gender: 'male' | 'female' = (speakerGender && speakerGender !== 'auto')
        ? speakerGender
        : (user?.voiceGender && user.voiceGender !== 'auto')
          ? user.voiceGender
          : 'male';

      // 1. Mobile nativo (Android e iOS): usa expo-speech calibrado
      if (Platform.OS !== 'web') {
        const spoken = liveTranslationService.speakWithNativeTts(text, effectiveLang, gender);
        if (spoken) return;

        const ttsUrl = liveTranslationService.getTtsAudioUrl(text, effectiveLang, gender);
        const { createAudioPlayer } = await import('expo-audio');
        const player = createAudioPlayer({ uri: ttsUrl });
        player.play();
        return;
      }

      // 2. Web: usa sintetização nativa via Web Speech API primeiro (sem dependência externa bloqueável)
      const spokenWeb = liveTranslationService.speakWithNativeTts(text, effectiveLang, gender);
      if (spokenWeb) return;

      // Fallback Web via HTML5 Audio se Web Speech API não sintetizar
      const ttsUrl = liveTranslationService.getTtsAudioUrl(text, effectiveLang, gender);
      if (ttsUrl && typeof window !== 'undefined' && typeof window.Audio !== 'undefined') {
        try {
          if (webAudioRef.current) {
            try { webAudioRef.current.pause(); } catch (_) {}
          }
          const audio = new window.Audio(ttsUrl);
          webAudioRef.current = audio;
          await audio.play();
          return;
        } catch (audioErr) {
          console.warn('[Chat Web TTS Audio Playback]', audioErr);
        }
      }
    } catch (e) {
      console.warn('[Chat] Erro ao reproduzir TTS da tradução do áudio:', e);
    }
  };

  const stopRecordingAndSend = async () => {
    if (!isRecording) return;
    const elapsedByClock = recordingStartMsRef.current
      ? Math.max(1, Math.round((Date.now() - recordingStartMsRef.current) / 1000))
      : 0;
    const recordedDurationSecs = Math.max(1, elapsedByClock || recordingSeconds || 1);
    stopRecordingTimer();
    setIsRecording(false);
    setRecordingSeconds(0);
    recordingStartMsRef.current = 0;

    const tempId = `temp_audio_${Date.now()}`;
    try {
      await audioRecorder.stop();
      const uri = audioRecorder.uri;
      if (uri) {
        // Feedback instantâneo na tela (Optimistic UI) — não trava o usuário esperando upload/STT
        const optimisticAudioMsg: Message = {
          id: tempId,
          senderId: user?.id || '',
          content: 'Transcrevendo áudio...',
          type: 'AUDIO',
          status: 'SENT',
          mediaUrl: uri,
          createdAt: new Date().toISOString(),
          senderVoiceGender: user?.voiceGender || 'male',
        };
        setMessages((prev) => [...prev, optimisticAudioMsg]);
        setTimeout(() => flatListRef.current?.scrollToEnd({ animated: true }), 80);

        let transcribedText = '';
        const myLangShort = (user?.preferredLanguage || (user as any)?.language || language || 'pt').split('-')[0].toLowerCase();
        let detectedLang = myLangShort;

        // 1. Transcrição ultrarrápida com Groq Whisper Turbo (formato json + language hint) e fallback Deepgram
        try {
          const groqKey = process.env.EXPO_PUBLIC_GROQ_API_KEY || '';
          let cachedWebBlob: Blob | null = null;

          if (groqKey) {
            try {
              const formData = new FormData();
              if (Platform.OS === 'web') {
                const fileResp = await fetch(uri);
                cachedWebBlob = await fileResp.blob();
                formData.append('file', cachedWebBlob as any, 'audio.m4a');
              } else {
                formData.append('file', {
                  uri: uri,
                  type: 'audio/m4a',
                  name: 'audio.m4a',
                } as any);
              }
              formData.append('model', 'whisper-large-v3-turbo');
              formData.append('language', myLangShort);
              formData.append('response_format', 'json');

              const groqResponse = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', {
                method: 'POST',
                headers: {
                  'Authorization': `Bearer ${groqKey}`,
                },
                body: formData,
              });

              if (groqResponse.ok) {
                const groqData = await groqResponse.json();
                transcribedText = groqData.text?.trim() || '';
                console.log(`[Audio STT Groq] Transcrição concluída: "${transcribedText}" (${detectedLang})`);
              } else {
                console.warn('[Audio STT Groq] Status:', groqResponse.status);
              }
            } catch (groqErr) {
              console.warn('[Audio STT Groq] Erro:', groqErr);
            }
          }

          // Fallback Deepgram se a Groq não transcrever
          if (!transcribedText) {
            try {
              const dgKey = process.env.EXPO_PUBLIC_DEEPGRAM_API_KEY || '926986400beb825901c4268a53576ad346931bb9';
              const dgUrl = `https://api.deepgram.com/v1/listen?language=${myLangShort}&punctuate=true&model=nova-2`;
              const audioBlob = cachedWebBlob || await (await fetch(uri)).blob();
              const dgResponse = await fetch(dgUrl, {
                method: 'POST',
                headers: {
                  'Authorization': `Token ${dgKey}`,
                  'Content-Type': audioBlob.type || 'audio/m4a',
                },
                body: audioBlob,
              });

              if (dgResponse.ok) {
                const dgData = await dgResponse.json();
                const alternative = dgData.results?.channels?.[0]?.alternatives?.[0];
                transcribedText = alternative?.transcript?.trim() || '';
                console.log(`[Audio STT Deepgram] Transcrição concluída: "${transcribedText}" (${detectedLang})`);
              } else {
                console.warn('[Audio STT Deepgram] Status de erro:', dgResponse.status);
              }
            } catch (dgErr) {
              console.warn('[Audio STT Deepgram] Erro:', dgErr);
            }
          }
        } catch (sttErr) {
          console.warn('[Chat] Erro na transcrição do áudio:', sttErr);
        }

        // 2. Tradução para o idioma do destinatário via translateText (DeepL + Google GTX)
        let translatedText = '';
        const targetLang = (remoteUserLanguageRef.current || remoteUserLanguage || myLangShort).split('-')[0].toLowerCase();
        const sourceLangShort = detectedLang.split('-')[0].toLowerCase();

        if (transcribedText && sourceLangShort !== targetLang) {
          let canTranslateAudio = true;
          try {
            const usage = await reportAudioTranslationUsage(recordedDurationSecs);
            audioRemainingRef.current = usage.audioSecondsRemaining;
            if (!usage.allowed) {
              canTranslateAudio = false;
              promptAudioQuotaExceeded();
            }
          } catch (qErr) {
            console.warn('[Chat] Falha ao contabilizar cota de áudio:', qErr);
          }

          if (canTranslateAudio) {
            try {
              translatedText = await translateText(transcribedText, targetLang);
            } catch (transErr) {
              console.warn('[Chat] Erro na tradução do áudio via translateText:', transErr);
            }
          }
        }

        const contentToSend = transcribedText || '[Áudio]';

        // Atualiza a bolha otimista com o texto transcrito enquanto finaliza o upload
        setMessages((prev) =>
          prev.map((m) =>
            m.id === tempId
              ? { ...m, content: contentToSend, translatedContent: translatedText || undefined, translatedLanguage: targetLang }
              : m
          )
        );

        const sentRes = await sendMessage({
          recipientId: id as string,
          type: 'AUDIO',
          content: contentToSend,
          translatedContent: translatedText || undefined,
          translatedLanguage: targetLang,
          senderVoiceGender: user?.voiceGender || 'male',
        } as any, uri);

        // Substitui imediatamente a mensagem temporária pela definitiva sem precisar recarregar 200 mensagens
        const createdRaw = sentRes?.data?.message || sentRes?.data;
        if (createdRaw?.id) {
          const normalized = normalizeMessage(createdRaw);
          setMessages((prev) => {
            if (prev.some((m) => m.id === normalized.id)) {
              return prev.filter((m) => m.id !== tempId);
            }
            return prev.map((m) => (m.id === tempId ? normalized : m));
          });
        } else {
          loadLiveMessages(true);
        }
      }
    } catch (e: any) {
      setMessages((prev) => prev.filter((m) => m.id !== tempId));
      console.error('Erro ao processar gravação:', e);
      const errorMsg = e.response?.data?.message || 'Não foi possível enviar o áudio gravado.';
      Alert.alert('Falha no Envio', errorMsg);
    }
  };

  const playAudio = async (msgId: string, url: string) => {
    try {
      if (!url) return;
      let targetUrl = url;
      if (!targetUrl.startsWith('http') && !targetUrl.startsWith('file://')) {
        targetUrl = `${SERVER_MEDIA_BASE}${targetUrl.startsWith('/') ? '' : '/'}${targetUrl}`;
      }

      // Reprodução no Navegador Web (Visitante / Desk) via HTML5 Audio
      if (Platform.OS === 'web') {
        if (webAudioRef.current) {
          try {
            webAudioRef.current.pause();
            webAudioRef.current.currentTime = 0;
          } catch (_) {}
          if (playingAudioId === msgId) {
            setPlayingAudioId(null);
            webAudioRef.current = null;
            return;
          }
        }
        const audio = new window.Audio(targetUrl);
        webAudioRef.current = audio;
        setPlayingAudioId(msgId);
        audio.onended = () => {
          setPlayingAudioId(null);
          webAudioRef.current = null;
        };
        audio.onerror = (e) => {
          console.warn('[Web Audio Playback Error]', e);
          setPlayingAudioId(null);
          webAudioRef.current = null;
        };
        audio.play().catch(err => {
          console.warn('[Web Audio Playback Blocked/Error]', err);
          setPlayingAudioId(null);
        });
        return;
      }

      // Reprodução no Mobile Nativo (Android / iOS)
      const cachedUrl = await getCachedMedia(targetUrl) || targetUrl;
      if (soundRef.current) {
        try { soundRef.current.remove(); } catch(_) {}
        if (playingAudioId === msgId) {
          setPlayingAudioId(null);
          soundRef.current = null;
          return;
        }
      }

      // Garante modo de áudio alto-falante e em modo silencioso
      try {
        await AudioModule.setAudioModeAsync({
          playsInSilentMode: true,
          allowsRecording: false,
          defaultToSpeaker: true,
        } as any);
      } catch (_) {}

      // Cria player de áudio compatível baixando para System FS
      const { createAudioPlayer } = await import('expo-audio');
      
      let finalUrl = cachedUrl;
      if (finalUrl.startsWith('http')) {
        if (typeof Paths !== 'undefined' && typeof File !== 'undefined') {
          try {
            const destinationFile = new File(Paths.cache, `playback_${msgId}.m4a`);
            const downloaded = await File.downloadFileAsync(finalUrl, destinationFile);
            finalUrl = downloaded.uri;
          } catch (err) {
            console.warn('[Chat] Failed to download audio for playback:', err);
          }
        }
      }
      
      const newPlayer = createAudioPlayer({ uri: finalUrl });
      soundRef.current = newPlayer;
      setPlayingAudioId(msgId);
      newPlayer.play();

      // Timeout fallback para parar indicador
      setTimeout(() => {
        if (playingAudioId === msgId) setPlayingAudioId(null);
      }, 30000);
    } catch(e) {
      console.warn('Erro ao tocar áudio:', e);
      Alert.alert('Erro', 'Formato de áudio não suportado no dispositivo.');
    }
  };

  // ─── RENDER MESSAGE ───────────────────────────────────────────────────────────
  const renderMessage = ({ item }: { item: Message }) => {
    const senderId = item.senderId || (item as any).sender_id;
    const isMe = senderId === user?.id;
    const isSelected = selectedMessage === item.id;
    const dateSrc = item.createdAt || (item as any).created_at;
    let formattedTime = '';
    if (dateSrc) {
      const d = new Date(dateSrc);
      formattedTime = `${d.getHours().toString().padStart(2, '0')}:${d.getMinutes().toString().padStart(2, '0')}`;
    }
    const rawMediaUrl = item.mediaUrl || (item as any).media_url;
    const mediaUrl = rawMediaUrl
      ? (rawMediaUrl.startsWith('http') ? rawMediaUrl : `${SERVER_MEDIA_BASE}${rawMediaUrl}`)
      : null;
    const userPreferredLang = user?.preferredLanguage || (user as any)?.language || language || 'pt-BR';
    const myLangShort = userPreferredLang.split('-')[0].toUpperCase();
    const isPaymentReq = Boolean(
      (item.content && item.content.includes('[PAYMENT_REQUEST]')) ||
      (item.translatedContent && item.translatedContent.includes('[PAYMENT_REQUEST]'))
    );
    const transContent = (!isMe && nativeTranslations[item.id]) ? nativeTranslations[item.id] : (item.translatedContent || (item as any).translated_content);
    const transLanguage = (!isMe && nativeTranslations[item.id]) ? myLangShort : (item.translatedLanguage || (item as any).translated_language);

    const renderTextWithLinks = (text: string, isMessageFromMe: boolean) => {
      if (!text) return null;
      const urlRegex = /(https?:\/\/[^\s]+)/g;
      const parts = text.split(urlRegex);
      const foundUrls: string[] = text.match(urlRegex) || [];

      return (
        <View>
          <Text style={[styles.messageText, isMessageFromMe ? styles.messageTextMe : styles.messageTextOther]}>
            {parts.map((part, index) => {
              if (part.match(urlRegex)) {
                return (
                  <Text
                    key={index}
                    style={{
                      color: isMessageFromMe ? '#93C5FD' : '#2563EB',
                      textDecorationLine: 'underline',
                      fontWeight: '700',
                    }}
                    onPress={() => {
                      Linking.openURL(part).catch((err) => console.error('Erro ao abrir link', err));
                    }}
                  >
                    {part}
                  </Text>
                );
              }
              return <React.Fragment key={index}>{part}</React.Fragment>;
            })}
          </Text>
          {foundUrls.length > 0 && (
            <View style={{ marginTop: 8, gap: 6 }}>
              {foundUrls.map((url, uIdx) => {
                const isCheckoutLink = url.includes('checkout') || url.includes('stripe') || url.includes('solana') || url.includes('pix');
                return (
                  <TouchableOpacity
                    key={uIdx}
                    onPress={() => {
                      Linking.openURL(url).catch((err) => console.error('Erro ao abrir URL:', err));
                    }}
                    style={{
                      flexDirection: 'row',
                      alignItems: 'center',
                      backgroundColor: isCheckoutLink ? '#10B981' : (isMessageFromMe ? 'rgba(255,255,255,0.2)' : Colors.primary),
                      paddingHorizontal: 12,
                      paddingVertical: 8,
                      borderRadius: 8,
                      gap: 6,
                      alignSelf: 'flex-start',
                    }}
                    activeOpacity={0.8}
                  >
                    <Feather name={isCheckoutLink ? 'credit-card' : 'external-link'} size={14} color="#fff" />
                    <Text style={{ color: '#fff', fontSize: 12, fontWeight: '700' }}>
                      {isCheckoutLink ? 'Abrir Link de Pagamento / Checkout' : 'Abrir Link'}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>
          )}
        </View>
      );
    };

    return (
      <View style={[styles.messageWrapper, isMe ? styles.messageWrapperMe : styles.messageWrapperOther]}>
        {!isMe && (
          <View style={styles.messageAvatar}>
            {profileImage ? (
              <CachedImage url={profileImage as string} style={{ width: 32, height: 32, borderRadius: 16 }} />
            ) : (
              <Text style={styles.messageAvatarText}>{(name as string)?.charAt(0) || 'U'}</Text>
            )}
          </View>
        )}

        <View style={styles.messageGroup}>
          <TouchableOpacity
            style={[
              styles.messageBubble,
              isMe ? styles.messageBubbleMe : styles.messageBubbleOther,
              (item.type === 'IMAGE' || item.type === 'VIDEO') && styles.messageBubbleMedia,
            ]}
            activeOpacity={0.85}
            onLongPress={() => setSelectedMessage(isSelected ? null : item.id)}
            onPress={() => isSelected && setSelectedMessage(null)}
          >
            {/* IMAGE */}
            {item.type === 'IMAGE' && mediaUrl && (
              <TouchableOpacity onPress={async () => {
                 const cached = await getCachedMedia(mediaUrl);
                 setFullscreenImage(cached);
              }} activeOpacity={0.9}>
                <CachedImage url={mediaUrl} style={styles.mediaImage} resizeMode="cover" />
              </TouchableOpacity>
            )}

            {/* VIDEO */}
            {item.type === 'VIDEO' && mediaUrl && (
              <TouchableOpacity
                onPress={async () => {
                  const cached = await getCachedMedia(mediaUrl);
                  setFullscreenVideo(cached);
                }}
                activeOpacity={0.9}
                style={{ position: 'relative', width: 220, height: 160, borderRadius: 12, overflow: 'hidden' }}
              >
                <ChatVideoPlayer url={mediaUrl} />
                <View style={[StyleSheet.absoluteFillObject, {
                  justifyContent: 'center',
                  alignItems: 'center',
                  backgroundColor: 'rgba(0,0,0,0.15)',
                }]}>
                  <View style={{
                    width: 48,
                    height: 48,
                    borderRadius: 24,
                    backgroundColor: 'rgba(0,0,0,0.5)',
                    justifyContent: 'center',
                    alignItems: 'center',
                  }}>
                    <Feather name="play" size={22} color="#fff" style={{ marginLeft: 3 }} />
                  </View>
                </View>
              </TouchableOpacity>
            )}

            {/* AUDIO */}
            {item.type === 'AUDIO' && (
              <View style={{ gap: 6, width: 230 }}>
                {/* Bolha Principal de Áudio */}
                <TouchableOpacity
                  style={styles.audioBubble}
                  onPress={() => {
                    const audioTarget = mediaUrl || (rawMediaUrl ? (rawMediaUrl.startsWith('http') ? rawMediaUrl : `${SERVER_MEDIA_BASE}${rawMediaUrl.startsWith('/') ? '' : '/'}${rawMediaUrl}`) : '');
                    if (audioTarget) {
                      playAudio(item.id, audioTarget);
                    } else if (transContent && transContent !== item.content && !transContent.startsWith('[Áudio]') && !transContent.startsWith('[Audio]')) {
                      playTranslatedAudioTts(transContent, transLanguage || myLangShort, (item as any).senderVoiceGender || 'male');
                    }
                  }}
                >
                  <View style={[styles.audioIconCircle, playingAudioId === item.id && styles.audioIconCirclePlaying]}>
                    <Feather name={playingAudioId === item.id ? 'pause' : 'play'} size={18} color="#fff" />
                  </View>
                  <View style={styles.audioWaveform}>
                    {[4, 7, 12, 9, 14, 8, 5, 11, 7, 4, 9, 6].map((h, i) => (
                      <View
                        key={i}
                        style={[styles.audioBar, { height: h * 2, backgroundColor: isMe ? 'rgba(255,255,255,0.7)' : Colors.primary }]}
                      />
                    ))}
                  </View>
                  <Text style={[styles.audioLabel, isMe ? styles.messageTextMe : styles.messageTextOther]}>
                    {playingAudioId === item.id ? 'Pausar' : 'Ouvir Áudio Gravado'}
                  </Text>
                </TouchableOpacity>

                {/* Transcrição em texto original do áudio */}
                {item.content && item.content !== '[Áudio]' && item.content !== 'Áudio' && item.content !== '[Audio]' && item.content !== 'Audio' && (
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 2 }}>
                    <Feather name="file-text" size={11} color={isMe ? 'rgba(255,255,255,0.7)' : Colors.light.textMuted} />
                    <Text style={[{ fontSize: 11, fontStyle: 'italic', flex: 1 }, isMe ? { color: 'rgba(255,255,255,0.85)' } : { color: Colors.light.textSecondary }]} numberOfLines={2}>
                      "{item.content}"
                    </Text>
                  </View>
                )}

                {/* Tradução simultânea do texto do áudio com Botões de Ação */}
                {transContent && transContent !== item.content && !transContent.startsWith('[Áudio]') && !transContent.startsWith('[Audio]') && (
                  <View style={{
                    marginTop: 4,
                    padding: 10,
                    borderRadius: 10,
                    backgroundColor: isMe ? 'rgba(255,255,255,0.18)' : 'rgba(34, 197, 94, 0.12)',
                    borderLeftWidth: 3,
                    borderLeftColor: isMe ? '#fff' : '#22c55e',
                    gap: 6
                  }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                        <Feather name="globe" size={12} color={isMe ? '#fff' : '#22c55e'} />
                        <Text style={{ fontSize: 10, fontWeight: '700', color: isMe ? '#fff' : '#22c55e', textTransform: 'uppercase' }}>
                          Tradução IA ({transLanguage || myLangShort})
                        </Text>
                      </View>
                    </View>
                    <Text style={[{ fontSize: 13, fontWeight: '600' }, isMe ? styles.messageTextMe : styles.messageTextOther]}>
                      {transContent}
                    </Text>

                    {/* Botões de Ouvir Voz IA no Idioma do Usuário e Áudio Original */}
                    <View style={{ flexDirection: 'row', gap: 6, marginTop: 4 }}>
                      <TouchableOpacity
                        onPress={() => playTranslatedAudioTts(transContent, transLanguage || myLangShort, isMe ? (user?.voiceGender || 'male') : ((item as any).senderVoiceGender || 'male'), item.id)}
                        style={{
                          flexDirection: 'row',
                          alignItems: 'center',
                          gap: 5,
                          backgroundColor: playingTtsId === item.id ? '#15803d' : '#22c55e',
                          paddingVertical: 6,
                          paddingHorizontal: 8,
                          borderRadius: 6,
                          flex: 1,
                          justifyContent: 'center'
                        }}
                      >
                        <Feather name={playingTtsId === item.id ? 'volume-x' : 'volume-2'} size={13} color="#fff" />
                        <Text style={{ color: '#fff', fontSize: 11, fontWeight: '700' }}>
                          {playingTtsId === item.id ? 'Ouvindo Voz IA...' : `Ouvir Voz IA (${transLanguage || myLangShort})`}
                        </Text>
                      </TouchableOpacity>

                      {(mediaUrl || rawMediaUrl) ? (
                        <TouchableOpacity
                          onPress={() => playAudio(item.id, mediaUrl || rawMediaUrl || '')}
                          style={{
                            flexDirection: 'row',
                            alignItems: 'center',
                            gap: 4,
                            backgroundColor: 'rgba(0,0,0,0.06)',
                            paddingVertical: 5,
                            paddingHorizontal: 7,
                            borderRadius: 6
                          }}
                        >
                          <Feather name="headphones" size={12} color={Colors.light.textSecondary} />
                          <Text style={{ color: Colors.light.textSecondary, fontSize: 10, fontWeight: '600' }}>
                            Original
                          </Text>
                        </TouchableOpacity>
                      ) : null}
                    </View>
                  </View>
                )}
              </View>
            )}

            {/* FILE */}
            {item.type === 'FILE' && (() => {
              let fileData: any = null;
              try { fileData = JSON.parse(item.content); } catch (_) {}
              const fName = fileData?.fileName || item.content || 'Arquivo';
              const fSize = fileData?.sizeLabel || '';
              const ext = fName.split('.').pop()?.toLowerCase() || '';

              const iconMap: Record<string, string> = {
                pdf: 'book-open', doc: 'file-text', docx: 'file-text',
                xls: 'grid', xlsx: 'grid', ppt: 'monitor', pptx: 'monitor',
                txt: 'align-left', csv: 'grid', zip: 'archive', rar: 'archive',
              };
              const colorMap: Record<string, string> = {
                pdf: '#ef4444', doc: '#3b82f6', docx: '#3b82f6',
                xls: '#22c55e', xlsx: '#22c55e', ppt: '#f97316', pptx: '#f97316',
                txt: '#6b7280', csv: '#22c55e', zip: '#8b5cf6', rar: '#8b5cf6',
              };
              const iconName = iconMap[ext] || 'file';
              const iconColor = colorMap[ext] || '#6366f1';

              return (
                <TouchableOpacity
                  onPress={() => {
                    if (mediaUrl) {
                      Linking.openURL(mediaUrl).catch(() =>
                        Alert.alert('Erro', 'Não foi possível abrir o arquivo.')
                      );
                    }
                  }}
                  activeOpacity={0.8}
                  style={{
                    width: 230,
                    gap: 8,
                  }}
                >
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                    <View style={{
                      width: 44, height: 44, borderRadius: 12,
                      backgroundColor: iconColor + '20',
                      justifyContent: 'center', alignItems: 'center',
                    }}>
                      <Feather name={iconName as any} size={22} color={iconColor} />
                    </View>
                    <View style={{ flex: 1 }}>
                      <Text
                        style={[{ fontSize: 13, fontWeight: '600' }, isMe ? styles.messageTextMe : styles.messageTextOther]}
                        numberOfLines={2}
                      >
                        {fName}
                      </Text>
                      {fSize ? (
                        <Text style={[{ fontSize: 11, marginTop: 2 }, isMe ? { color: 'rgba(255,255,255,0.6)' } : { color: Colors.light.textMuted }]}>
                          {fSize}
                        </Text>
                      ) : null}
                    </View>
                  </View>
                  <View style={[{
                    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
                    paddingTop: 6, borderTopWidth: 1,
                  }, isMe ? { borderTopColor: 'rgba(255,255,255,0.2)' } : { borderTopColor: Colors.light.border }]}>
                    <Text style={[{ fontSize: 13, fontWeight: '600' }, isMe ? { color: '#fff' } : { color: Colors.primary }]}>
                      Abrir Arquivo
                    </Text>
                    <Feather name="download" size={16} color={isMe ? 'rgba(255,255,255,0.8)' : Colors.primary} />
                  </View>
                </TouchableOpacity>
              );
            })()}

            {/* PAYMENT REQUEST / COBRANÇA */}
            {isPaymentReq && (() => {
              let payData: any = null;
              try {
                if (item.translatedContent && item.translatedContent.includes('[PAYMENT_REQUEST]')) {
                  const jsonStr = item.translatedContent.slice(item.translatedContent.indexOf('[PAYMENT_REQUEST]') + '[PAYMENT_REQUEST]'.length);
                  payData = JSON.parse(jsonStr);
                }
              } catch (_) {}

              if (!payData && item.content && item.content.includes('[PAYMENT_REQUEST]')) {
                try {
                  const jsonStr = item.content.slice(item.content.indexOf('[PAYMENT_REQUEST]') + '[PAYMENT_REQUEST]'.length);
                  payData = JSON.parse(jsonStr);
                } catch (_) {}
              }

              if (!payData) {
                return (
                  <View style={{ padding: 10 }}>
                    <Text style={[styles.messageText, isMe ? styles.messageTextMe : styles.messageTextOther]}>
                      💳 Solicitação de Pagamento
                    </Text>
                  </View>
                );
              }

              const amountNum = Number(payData.amount) || 0;
              const formattedBrl = `R$ ${amountNum.toFixed(2).replace('.', ',')}`;
              const approxUsdc = (amountNum / 5.60).toFixed(2);

              const handlePay = () => {
                router.push({
                  pathname: '/checkout',
                  params: {
                    amount: amountNum.toFixed(2),
                    table: payData.table || '01',
                    merchant: payData.merchantName || (name as string) || 'Atendimento / Restaurante',
                  },
                });
              };

              const handleCopyLink = async () => {
                if (payData.checkoutUrl) {
                  await Clipboard.setStringAsync(payData.checkoutUrl);
                  Alert.alert('Link Copiado!', 'Link de pagamento copiado para a área de transferência.');
                }
              };

              return (
                <View style={{
                  width: 260,
                  backgroundColor: '#0F172A',
                  borderRadius: 14,
                  padding: 14,
                  borderWidth: 1.5,
                  borderColor: '#10B981',
                  gap: 10,
                }}>
                  {/* Cabeçalho do Card */}
                  <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                      <View style={{
                        width: 32,
                        height: 32,
                        borderRadius: 16,
                        backgroundColor: 'rgba(16, 185, 129, 0.2)',
                        alignItems: 'center',
                        justifyContent: 'center',
                      }}>
                        <Feather name="credit-card" size={16} color="#10B981" />
                      </View>
                      <View>
                        <Text style={{ fontSize: 13, fontWeight: '800', color: '#F8FAFC' }}>
                          Conta / Cobrança
                        </Text>
                        <Text style={{ fontSize: 11, color: '#94A3B8' }}>
                          {payData.table ? `Ref: ${payData.table}` : 'Atendimento'}
                        </Text>
                      </View>
                    </View>
                    <View style={{ backgroundColor: 'rgba(16, 185, 129, 0.15)', paddingHorizontal: 6, paddingVertical: 2, borderRadius: 6 }}>
                      <Text style={{ fontSize: 10, fontWeight: '700', color: '#10B981' }}>Checkout</Text>
                    </View>
                  </View>

                  {/* Descrição */}
                  {payData.description ? (
                    <Text style={{ fontSize: 12, color: '#CBD5E1', fontStyle: 'italic' }}>
                      "{payData.description}"
                    </Text>
                  ) : null}

                  {/* Valor Principal em Destaque */}
                  <View style={{
                    backgroundColor: 'rgba(255, 255, 255, 0.05)',
                    padding: 10,
                    borderRadius: 10,
                    alignItems: 'center',
                    borderWidth: 1,
                    borderColor: 'rgba(255, 255, 255, 0.1)',
                  }}>
                    <Text style={{ fontSize: 11, color: '#94A3B8', textTransform: 'uppercase', fontWeight: '600' }}>
                      Valor Total da Conta
                    </Text>
                    <Text style={{ fontSize: 24, fontWeight: '900', color: '#38BDF8', marginVertical: 2 }}>
                      {formattedBrl}
                    </Text>
                    <Text style={{ fontSize: 11, color: '#A855F7', fontWeight: '700' }}>
                      ≈ ${approxUsdc} USDC (Solana Pay)
                    </Text>
                  </View>

                  {/* Métodos Aceitos */}
                  <View style={{ flexDirection: 'row', gap: 4, flexWrap: 'wrap', justifyContent: 'center' }}>
                    <View style={{ paddingHorizontal: 6, paddingVertical: 2, borderRadius: 6, backgroundColor: 'rgba(168, 85, 247, 0.15)', borderWidth: 1, borderColor: '#A855F7' }}>
                      <Text style={{ fontSize: 9, fontWeight: '700', color: '#A855F7' }}>⚡ Solana Pay</Text>
                    </View>
                    <View style={{ paddingHorizontal: 6, paddingVertical: 2, borderRadius: 6, backgroundColor: 'rgba(34, 197, 94, 0.15)', borderWidth: 1, borderColor: '#22C55E' }}>
                      <Text style={{ fontSize: 9, fontWeight: '700', color: '#22C55E' }}>PIX Instantâneo</Text>
                    </View>
                    <View style={{ paddingHorizontal: 6, paddingVertical: 2, borderRadius: 6, backgroundColor: 'rgba(56, 189, 248, 0.15)', borderWidth: 1, borderColor: '#38BDF8' }}>
                      <Text style={{ fontSize: 9, fontWeight: '700', color: '#38BDF8' }}>Cartão / Apple Pay</Text>
                    </View>
                  </View>

                  {/* Botão de Pagar / Ação */}
                  <TouchableOpacity
                    onPress={handlePay}
                    style={{
                      backgroundColor: '#10B981',
                      paddingVertical: 12,
                      borderRadius: 10,
                      alignItems: 'center',
                      justifyContent: 'center',
                      flexDirection: 'row',
                      gap: 6,
                    }}
                    activeOpacity={0.85}
                  >
                    <Feather name="shield" size={15} color="#fff" />
                    <Text style={{ color: '#fff', fontWeight: '800', fontSize: 13 }}>
                      {isMe ? 'Visualizar Checkout' : 'Pagar Agora / Checkout'}
                    </Text>
                  </TouchableOpacity>

                  {/* Botão de Copiar Link */}
                  {payData.checkoutUrl ? (
                    <TouchableOpacity
                      onPress={handleCopyLink}
                      style={{
                        paddingVertical: 6,
                        alignItems: 'center',
                        justifyContent: 'center',
                        flexDirection: 'row',
                        gap: 4,
                      }}
                    >
                      <Feather name="copy" size={12} color="#94A3B8" />
                      <Text style={{ color: '#94A3B8', fontSize: 11, fontWeight: '600' }}>
                        Copiar Link de Pagamento
                      </Text>
                    </TouchableOpacity>
                  ) : null}
                </View>
              );
            })()}

            {/* TEXT */}
            {!isPaymentReq && (item.type === 'TEXT' || (!item.type && item.content)) && (
              renderTextWithLinks(item.content, isMe)
            )}

            {/* LOCATION */}
            {item.type === 'LOCATION' && (() => {
              let locData = null;
              try {
                locData = JSON.parse(item.content);
              } catch (_) {}

              return (
                <TouchableOpacity
                  onPress={() => {
                    if (locData && locData.latitude && locData.longitude) {
                      const url = `https://www.google.com/maps/search/?api=1&query=${locData.latitude},${locData.longitude}`;
                      Linking.openURL(url).catch((err) => console.error('Erro ao abrir mapa', err));
                    }
                  }}
                  style={styles.locationContainer}
                  activeOpacity={0.8}
                >
                  <View style={styles.locationHeader}>
                    <View style={[styles.locationIconCircle, isMe ? styles.locationIconCircleMe : styles.locationIconCircleOther]}>
                      <Feather name="map-pin" size={20} color="#fff" />
                    </View>
                    <View style={styles.locationTextContainer}>
                      <Text style={[styles.locationTitle, isMe ? styles.locationTextMe : styles.locationTextOther]}>
                        Localização
                      </Text>
                      <Text style={[styles.locationAddress, isMe ? styles.locationSubtextMe : styles.locationSubtextOther]} numberOfLines={2}>
                        {locData ? locData.address : 'Ver no mapa'}
                      </Text>
                    </View>
                  </View>
                  <View style={[styles.locationActionLine, isMe ? styles.locationActionLineMe : styles.locationActionLineOther]}>
                    <Text style={[styles.locationActionText, isMe ? styles.locationActionTextMe : styles.locationActionTextOther]}>
                      Visualizar no Mapa
                    </Text>
                    <Feather name="chevron-right" size={16} color={isMe ? 'rgba(255,255,255,0.8)' : Colors.primary} />
                  </View>
                </TouchableOpacity>
              );
            })()}

            {/* Caption para imagem/vídeo */}
            {(item.type === 'IMAGE' || item.type === 'VIDEO') && item.content && (
              <Text style={[styles.messageText, isMe ? styles.messageTextMe : styles.messageTextOther, { marginTop: 4 }]}>
                {item.content}
              </Text>
            )}

            {/* Tradução */}
            {transContent && !isPaymentReq && (
              <View style={[styles.translationBox, isMe ? styles.translationBoxMe : styles.translationBoxOther]}>
                <Text style={[styles.translationLabel, isMe ? styles.messageTextMe : styles.messageTextOther]}>
                  Tradução ({transLanguage}):
                </Text>
                {renderTextWithLinks(transContent, isMe)}
              </View>
            )}

            <View style={styles.messageFooter}>
              <Text style={[styles.messageTime, isMe ? styles.messageTimeMe : styles.messageTimeOther]}>
                {formattedTime}
              </Text>
              {isMe && (
                <Text style={styles.messageStatus}>
                  {item.status === 'SENT' && <Feather name="check" size={10} color="rgba(255,255,255,0.9)" />}
                  {item.status === 'DELIVERED' && <Feather name="check-circle" size={10} color="rgba(255,255,255,0.9)" />}
                  {item.status === 'READ' && <Feather name="check-circle" size={10} color={Colors.accent} />}
                </Text>
              )}
            </View>
          </TouchableOpacity>

          {isSelected && (
            <View style={[styles.actionPopover, isMe ? styles.actionPopoverMe : styles.actionPopoverOther]}>
              {/* Traduzir manualmente — aparece quando não há tradução automática */}
              {(item.type === 'TEXT' || item.type === 'AUDIO') && !transContent && (
                <TouchableOpacity
                  style={styles.actionBtn}
                  onPress={async () => {
                    try {
                      const r = await api.post('/messages/translate', {
                        messageId: item.id,
                        targetLanguage: user?.preferredLanguage || 'pt-BR',
                      });
                      const tContent = r.data?.data?.translated_content;
                      const tLang = r.data?.data?.translated_language;
                      if (tContent) {
                        setMessages(prev =>
                          prev.map(m =>
                            m.id === item.id
                              ? { ...m, translatedContent: tContent, translatedLanguage: tLang }
                              : m
                          )
                        );
                      }
                    } catch {
                      Alert.alert('Tradução', 'Não foi possível traduzir a mensagem.');
                    }
                    setSelectedMessage(null);
                  }}
                >
                  <Feather name="globe" size={16} color={Colors.primary} />
                </TouchableOpacity>
              )}
              {/* Exibir/ocultar tradução existente */}
              {transContent && (
                <TouchableOpacity style={styles.actionBtn} onPress={() => setSelectedMessage(null)}>
                  <Feather name="globe" size={16} color={Colors.light.text} />
                </TouchableOpacity>
              )}
              <TouchableOpacity style={styles.actionBtn}><Feather name="smile" size={16} color={Colors.light.text} /></TouchableOpacity>
              {isMe && <TouchableOpacity style={styles.actionBtn}><Feather name="edit-2" size={16} color={Colors.light.text} /></TouchableOpacity>}
              {isMe && (
                <TouchableOpacity style={styles.actionBtn} onPress={() => handleDeleteMessage(item.id)}>
                  <Feather name="trash-2" size={16} color={Colors.error} />
                </TouchableOpacity>
              )}
              <TouchableOpacity style={styles.actionBtn}><Feather name="flag" size={16} color={Colors.light.text} /></TouchableOpacity>
            </View>
          )}
        </View>
      </View>
    );
  };

  return (
    <SafeAreaView style={styles.container}>
      {/* Header */}
      <View style={styles.header}>
        <TouchableOpacity style={styles.backButton} onPress={() => router.back()}>
          <Feather name="arrow-left" size={24} color={Colors.light.text} />
        </TouchableOpacity>

        {/* Contact Profile Image in Header */}
        <View style={styles.headerAvatarContainer}>
          {profileImage ? (
            <CachedImage url={profileImage as string} style={styles.headerAvatar} />
          ) : (
            <View style={styles.headerAvatarFallback}>
              <Text style={styles.headerAvatarText}>{(name as string)?.charAt(0) || '?'}</Text>
            </View>
          )}
        </View>

        <View style={styles.headerInfo}>
          <Text style={styles.headerName} numberOfLines={1}>{name || 'Chat'}</Text>
          <Text style={[styles.headerStatus, status === 'online' && styles.headerStatusOnline]}>
            {status === 'online' ? '● Online' : 'Offline'}
          </Text>
        </View>
        <View style={styles.headerActions}>
          {isRoom === 'true' ? (
            <TouchableOpacity
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                gap: 5,
                backgroundColor: '#E0F2FE',
                paddingHorizontal: 10,
                paddingVertical: 6,
                borderRadius: 16,
                borderWidth: 1,
                borderColor: '#0284C7',
                marginRight: 4,
              }}
              onPress={() => setRoomInviteModalVisible(true)}
              activeOpacity={0.8}
            >
              <Feather name="maximize" size={14} color="#0369A1" />
              <Text style={{ fontSize: 12, fontWeight: '700', color: '#0369A1' }}>
                QR Modo Guia
              </Text>
            </TouchableOpacity>
          ) : (
            <TouchableOpacity
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                gap: 5,
                backgroundColor: '#FEF3C7',
                paddingHorizontal: 11,
                paddingVertical: 6,
                borderRadius: 16,
                borderWidth: 1,
                borderColor: '#D97706',
                marginRight: 2,
              }}
              onPress={() => {
                router.push({
                  pathname: '/(tabs)/products',
                  params: { sellerId: id as string, sellerName: name as string },
                });
              }}
              activeOpacity={0.8}
            >
              <Feather name="book-open" size={14} color="#B45309" />
              <Text style={{ fontSize: 12, fontWeight: '800', color: '#B45309', letterSpacing: 0.4 }}>
                MENU
              </Text>
            </TouchableOpacity>
          )}
          <TouchableOpacity style={styles.headerActionBtn} onPress={() => handleStartCall('audio')}><Feather name="phone" size={20} color={Colors.primary} /></TouchableOpacity>
          <TouchableOpacity style={styles.headerActionBtn} onPress={() => handleStartCall('video')}><Feather name="video" size={20} color={Colors.primary} /></TouchableOpacity>
          <TouchableOpacity style={styles.headerActionBtn} onPress={() => setHeaderMenuVisible(true)}>
             <Feather name="more-vertical" size={20} color={Colors.primary} />
          </TouchableOpacity>
        </View>

        {headerMenuVisible && (
          <Modal transparent visible animationType="fade" onRequestClose={() => setHeaderMenuVisible(false)}>
            <Pressable style={{flex: 1, backgroundColor: 'rgba(0,0,0,0.1)'}} onPress={() => setHeaderMenuVisible(false)}>
              <View style={{position: 'absolute', top: 60, right: 10, backgroundColor: Colors.light.surface, borderRadius: 10, elevation: 6, shadowColor: '#000', shadowOffset: {width: 0, height: 2}, shadowOpacity: 0.18, shadowRadius: 8, width: 230, overflow: 'hidden'}}>

                {/* Opção de Convidar Participantes para o Modo Guia */}
                {isRoom === 'true' && (
                  <TouchableOpacity
                    style={{padding: 14, borderBottomWidth: 1, borderBottomColor: Colors.light.border, flexDirection: 'row', alignItems: 'center', gap: 10}}
                    onPress={() => {
                      setHeaderMenuVisible(false);
                      setRoomInviteModalVisible(true);
                    }}
                  >
                    <Feather name="maximize" size={16} color={Colors.primary} />
                    <Text style={{color: Colors.primary, fontWeight: '700', fontSize: 13}}>
                      QR Code do Modo Guia
                    </Text>
                  </TouchableOpacity>
                )}

                {/* Cobrança / Enviar Conta */}
                <TouchableOpacity
                  style={{padding: 14, borderBottomWidth: 1, borderBottomColor: Colors.light.border, flexDirection: 'row', alignItems: 'center', gap: 10}}
                  onPress={() => {
                    setHeaderMenuVisible(false);
                    setChargeModalVisible(true);
                  }}
                >
                  <Feather name="credit-card" size={16} color="#10B981" />
                  <Text style={{color: '#10B981', fontWeight: '700', fontSize: 13}}>Cobrar / Enviar Conta</Text>
                </TouchableOpacity>

                {/* MENU (Cardápio / Produtos do Estabelecimento) */}
                <TouchableOpacity
                  style={{padding: 14, borderBottomWidth: 1, borderBottomColor: Colors.light.border, flexDirection: 'row', alignItems: 'center', gap: 10}}
                  onPress={() => {
                    setHeaderMenuVisible(false);
                    router.push({
                      pathname: '/(tabs)/products',
                      params: { sellerId: id as string, sellerName: name as string },
                    });
                  }}
                >
                  <Feather name="book-open" size={16} color="#B45309" />
                  <Text style={{color: '#B45309', fontWeight: '700', fontSize: 13}}>MENU</Text>
                </TouchableOpacity>

                {/* Bloquear */}
                <TouchableOpacity
                  style={{padding: 14, borderBottomWidth: 1, borderBottomColor: Colors.light.border, flexDirection: 'row', alignItems: 'center', gap: 10}}
                  onPress={handleBlockUser}
                >
                  <Feather name="slash" size={16} color={Colors.error} />
                  <Text style={{color: Colors.error, fontWeight: 'bold', fontSize: 13}}>Bloquear Usuário</Text>
                </TouchableOpacity>

                {/* Denunciar */}
                <TouchableOpacity
                  style={{padding: 14, flexDirection: 'row', alignItems: 'center', gap: 10}}
                  onPress={handleReportUser}
                >
                  <Feather name="alert-triangle" size={16} color={Colors.error} />
                  <Text style={{color: Colors.error, fontWeight: 'bold', fontSize: 13}}>Denunciar Usuário</Text>
                </TouchableOpacity>

              </View>
            </Pressable>
          </Modal>
        )}
      </View>

      {/* Banner Informativo do Modo Guia */}
      {isRoom === 'true' && (
        <View style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: 8,
          paddingHorizontal: Spacing.md,
          paddingVertical: 8,
          backgroundColor: '#F0F9FF',
          borderBottomWidth: 1,
          borderBottomColor: '#BAE6FD',
        }}>
          <Feather
            name="headphones"
            size={16}
            color="#0369A1"
          />
          <Text style={{ flex: 1, fontSize: 12, color: '#0C4A6E', fontWeight: '600' }}>
            🎧 Modo Guia: Todos na mesma sala recebem a transmissão traduzida instantaneamente em seu próprio idioma nativo.
          </Text>
        </View>
      )}

      {/* Fullscreen Image Modal */}
      <Modal visible={!!fullscreenImage} transparent animationType="fade">
        <Pressable style={styles.fullscreenModal} onPress={() => setFullscreenImage(null)}>
          {fullscreenImage && (
            <Image source={{ uri: fullscreenImage }} style={styles.fullscreenImage} resizeMode="contain" />
          )}
          <TouchableOpacity style={styles.fullscreenClose} onPress={() => setFullscreenImage(null)}>
            <Feather name="x" size={28} color="#fff" />
          </TouchableOpacity>
        </Pressable>
      </Modal>

      {/* Fullscreen Video Modal */}
      <Modal visible={!!fullscreenVideo} transparent animationType="fade" onRequestClose={() => setFullscreenVideo(null)}>
        <View style={styles.fullscreenModal}>
          {fullscreenVideo && (
            <ActualFullscreenVideoPlayer videoUrl={fullscreenVideo} />
          )}
          <TouchableOpacity style={styles.fullscreenClose} onPress={() => setFullscreenVideo(null)}>
            <Feather name="x" size={28} color="#fff" />
          </TouchableOpacity>
        </View>
      </Modal>

      {/* Media Menu Bottom Sheet */}
      <Modal visible={showMediaMenu} transparent animationType="slide">
        <Pressable style={styles.mediaMenuOverlay} onPress={() => setShowMediaMenu(false)}>
          <View style={styles.mediaMenuSheet}>
            <Text style={styles.mediaMenuTitle}>Enviar mídia</Text>
            <View style={styles.mediaMenuGrid}>
              <TouchableOpacity style={styles.mediaMenuOption} onPress={() => handlePickImage(false)}>
                <View style={[styles.mediaMenuIcon, { backgroundColor: '#6366f1' }]}>
                  <Feather name="image" size={20} color="#fff" />
                </View>
                <Text style={styles.mediaMenuLabel}>Galeria</Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.mediaMenuOption} onPress={() => handlePickImage(true)}>
                <View style={[styles.mediaMenuIcon, { backgroundColor: '#10b981' }]}>
                  <Feather name="camera" size={20} color="#fff" />
                </View>
                <Text style={styles.mediaMenuLabel}>Câmera</Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.mediaMenuOption} onPress={handlePickVideo}>
                <View style={[styles.mediaMenuIcon, { backgroundColor: '#f59e0b' }]}>
                  <Feather name="film" size={20} color="#fff" />
                </View>
                <Text style={styles.mediaMenuLabel}>Vídeo</Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.mediaMenuOption} onPress={handleSendLocation}>
                <View style={[styles.mediaMenuIcon, { backgroundColor: '#3b82f6' }]}>
                  <Feather name="map-pin" size={20} color="#fff" />
                </View>
                <Text style={styles.mediaMenuLabel}>Localização</Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.mediaMenuOption} onPress={handlePickFile}>
                <View style={[styles.mediaMenuIcon, { backgroundColor: '#8b5cf6' }]}>
                  <Feather name="file-text" size={20} color="#fff" />
                </View>
                <Text style={styles.mediaMenuLabel}>Arquivo</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.mediaMenuOption}
                onPress={() => {
                  setShowMediaMenu(false);
                  setChargeModalVisible(true);
                }}
              >
                <View style={[styles.mediaMenuIcon, { backgroundColor: '#10b981' }]}>
                  <Feather name="credit-card" size={20} color="#fff" />
                </View>
                <Text style={styles.mediaMenuLabel}>Cobrança</Text>
              </TouchableOpacity>
            </View>
          </View>
        </Pressable>
      </Modal>

      {/* Chat Area */}
      <KeyboardAvoidingView
        style={styles.chatArea}
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        keyboardVerticalOffset={Platform.OS === 'ios' ? 0 : 25}
      >
        <FlatList
          ref={flatListRef}
          data={messages}
          keyExtractor={(item) => item.id}
          renderItem={renderMessage}
          contentContainerStyle={styles.messageList}
          onContentSizeChange={() => flatListRef.current?.scrollToEnd()}
        />

        {/* Input Bar */}
        <View style={styles.inputContainer}>
            <TouchableOpacity style={styles.inputAction} onPress={() => setShowMediaMenu(true)}>
              <Feather name="paperclip" size={24} color={showMediaMenu ? Colors.primary : Colors.light.textSecondary} />
            </TouchableOpacity>

            <TouchableOpacity style={styles.inputAction} onPress={() => setScheduleModalVisible(true)}>
              <Feather name="clock" size={24} color={(scheduleDateObj) ? Colors.secondaryDark : Colors.light.textSecondary} />
            </TouchableOpacity>

            {isRecording ? (
              <View
                style={{
                  flex: 1,
                  flexDirection: 'row',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  backgroundColor: '#FEF2F2',
                  borderWidth: 1,
                  borderColor: '#FCA5A5',
                  borderRadius: 20,
                  paddingHorizontal: 14,
                  paddingVertical: 10,
                  marginHorizontal: 6,
                }}
              >
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                  <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: '#EF4444' }} />
                  <Text style={{ color: '#DC2626', fontWeight: '800', fontSize: 15, fontVariant: ['tabular-nums'] }}>
                    {formatRecordingDuration(recordingSeconds)}
                  </Text>
                  <Text style={{ color: '#991B1B', fontSize: 12, fontWeight: '600' }}>
                    Gravando...
                  </Text>
                </View>
                <TouchableOpacity
                  onPress={cancelRecording}
                  style={{ paddingHorizontal: 10, paddingVertical: 4, backgroundColor: '#FEE2E2', borderRadius: 12 }}
                >
                  <Text style={{ color: '#B91C1C', fontSize: 12, fontWeight: '700' }}>Cancelar</Text>
                </TouchableOpacity>
              </View>
            ) : (
              <TextInput
                style={styles.textInput}
                value={inputValue}
                onChangeText={setInputValue}
                placeholder="Digite uma mensagem..."
                placeholderTextColor={Colors.light.textMuted}
                multiline
              />
            )}

            {isSending ? (
              <View style={styles.sendButton}>
                <ActivityIndicator size="small" color="#fff" />
              </View>
            ) : inputValue.trim() ? (
              <TouchableOpacity style={styles.sendButton} onPress={handleSendText}>
                <Feather name="send" size={20} color="#fff" style={{ marginLeft: -2, marginTop: 2 }} />
              </TouchableOpacity>
            ) : (
              <Animated.View style={{ transform: [{ scale: isRecording ? pulseAnim : 1 }] }}>
                <TouchableOpacity
                  style={[styles.sendButton, isRecording && styles.sendButtonRecording]}
                  onPress={isRecording ? stopRecordingAndSend : startRecording}
                >
                  <Feather name="mic" size={20} color="#fff" />
                </TouchableOpacity>
              </Animated.View>
            )}
          </View>

        {isRecording && (
          <View style={styles.recordingBanner}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <Feather name="mic" size={14} color="#ef4444" />
              <Text style={[styles.recordingBannerText, { fontVariant: ['tabular-nums'], fontWeight: '700' }]}>
                {formatRecordingDuration(recordingSeconds)}
              </Text>
              <Text style={styles.recordingBannerText}>• Gravando... Toque no mic para enviar</Text>
            </View>
            <TouchableOpacity onPress={cancelRecording} style={{ marginLeft: 12, paddingHorizontal: 8, paddingVertical: 2 }}>
              <Text style={{ color: '#94A3B8', fontSize: 12, fontWeight: '700' }}>Cancelar</Text>
            </TouchableOpacity>
          </View>
        )}
      </KeyboardAvoidingView>

      {/* Modal Nativo de Chamada */}
      <Modal visible={callModalVisible} animationType="fade" transparent statusBarTranslucent>
        <View style={styles.callModal}>
          {callStatus === 'in-call' ? (
            <View style={{ width: '100%', height: '100%', flex: 1, position: 'relative' }}>
              {/* Botão flutuante de segurança para encerrar/sair da chamada e voltar à conversa */}
              <TouchableOpacity
                style={{
                  position: 'absolute',
                  top: 24,
                  right: 20,
                  zIndex: 99999,
                  backgroundColor: '#ef4444',
                  paddingHorizontal: 14,
                  paddingVertical: 8,
                  borderRadius: 20,
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: 6,
                  elevation: 10,
                }}
                onPress={handleHangUp}
              >
                <Feather name="phone-off" size={16} color="#fff" />
                <Text style={{ color: '#fff', fontWeight: 'bold', fontSize: 13 }}>Encerrar</Text>
              </TouchableOpacity>

              {Platform.OS === 'web' ? (
                React.createElement('iframe', {
                  ref: iframeRef,
                  srcDoc: getWebRtcHtml({
                    iceServers: iceServers,
                    isCaller: callDirection === 'outgoing',
                    callType: callType,
                    targetName: (callDirection === 'incoming' ? callerName : name) || 'Usuário',
                    userName: user?.name || user?.nickname || 'Usuário',
                    userId: user?.id || 'temp_user',
                    targetId: id || '',
                    userLanguage: user?.preferredLanguage || (user as any)?.language || language || 'pt-BR',
                    remoteLanguage: remoteUserLanguage || '',
                    roomId: currentRoomId,
                    groqApiKey: process.env.EXPO_PUBLIC_GROQ_API_KEY || '',
                    deepgramApiKey: process.env.EXPO_PUBLIC_DEEPGRAM_API_KEY || '926986400beb825901c4268a53576ad346931bb9',
                  }),
                  style: { width: '100%', height: '100%', border: 'none', background: '#041527' },
                  allow: 'camera; microphone; autoplay; display-capture',
                })
              ) : (
                <WebView
                  ref={webViewRef}
                  style={{ flex: 1 }}
                  source={{
                    html: getWebRtcHtml({
                      iceServers: iceServers,
                      isCaller: callDirection === 'outgoing',
                      callType: callType,
                      targetName: (callDirection === 'incoming' ? callerName : name) || 'Usuário',
                      userName: user?.name || user?.nickname || 'Usuário',
                      userId: user?.id || 'temp_user',
                      targetId: id || '',
                      userLanguage: user?.preferredLanguage || (user as any)?.language || language || 'pt-BR',
                      remoteLanguage: remoteUserLanguage || '',
                      roomId: currentRoomId,
                      groqApiKey: process.env.EXPO_PUBLIC_GROQ_API_KEY || '',
                      deepgramApiKey: process.env.EXPO_PUBLIC_DEEPGRAM_API_KEY || '926986400beb825901c4268a53576ad346931bb9',
                    }),
                    baseUrl: 'https://localhost'
                  }}
                  originWhitelist={['*']}
                  allowsInlineMediaPlayback
                  mediaPlaybackRequiresUserAction={false}
                  mediaCapturePermissionGrantType="grant"
                  allowsProtectedMedia
                  domStorageEnabled
                  javaScriptEnabled
                  {...({ onPermissionRequest: (request: any) => request.grant(request.resources) } as any)}
                  onMessage={(event) => {
                    handleCallBridgeMessage(event.nativeEvent.data);
                  }}
                />
              )}
            </View>
          ) : (
            <>
              {/* Avatar */}
              <View style={styles.callAvatar}>
                {profileImage ? (
                  <CachedImage url={profileImage as string} style={{ width: 112, height: 112, borderRadius: 56 }} />
                ) : (
                  <Text style={styles.callAvatarText}>
                    {callDirection === 'incoming'
                      ? callerName?.charAt(0)?.toUpperCase() || '?'
                      : (name as string)?.charAt(0)?.toUpperCase() || '?'}
                  </Text>
                )}
              </View>
              <Text style={styles.callName}>
                {callDirection === 'incoming' ? callerName : name}
              </Text>
              <Text style={styles.callStatus}>
                {callStatus === 'calling'
                  ? callDirection === 'incoming'
                    ? (callType === 'video' ? '📹 Chamada de vídeo recebida' : '📞 Chamada recebida')
                    : (callType === 'video' ? '📹 Chamada de vídeo...' : '📞 Ligando...')
                  : 'Chamada encerrada'}
              </Text>

              {/* Botões de controle */}
              {callDirection === 'incoming' && callStatus === 'calling' ? (
                // Chamada de entrada: Atender e Rejeitar
                <View style={styles.callControls}>
                  <TouchableOpacity style={[styles.callBtnMute, { backgroundColor: '#22c55e' }]} onPress={handleAcceptCall}>
                    <Feather name="phone" size={28} color="#fff" />
                  </TouchableOpacity>
                  <TouchableOpacity style={styles.callBtnHangup} onPress={handleRejectCall}>
                    <Feather name="phone-off" size={28} color="#fff" />
                  </TouchableOpacity>
                </View>
              ) : (
                // Chamada de saída ou em andamento
                <View style={styles.callControls}>
                  <TouchableOpacity style={styles.callBtnMute}>
                    <Feather name="mic-off" size={24} color="#fff" />
                  </TouchableOpacity>
                  <TouchableOpacity style={styles.callBtnHangup} onPress={handleHangUp}>
                    <Feather name="phone-off" size={28} color="#fff" />
                  </TouchableOpacity>
                  {callType === 'video' && (
                    <TouchableOpacity style={styles.callBtnMute}>
                      <Feather name="camera-off" size={24} color="#fff" />
                    </TouchableOpacity>
                  )}
                </View>
              )}
            </>
          )}
        </View>
      </Modal>

      {/* Schedule Message Modal */}
      <Modal visible={scheduleModalVisible} animationType="slide" transparent>
        <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : 'height'} style={styles.mediaMenuOverlay}>
          <View style={styles.mediaMenuSheet}>
            <View style={{flexDirection: 'row', alignItems: 'center', marginBottom: 20}}>
               <Feather name="clock" size={24} color={Colors.primary} style={{marginRight: 12}} />
               <Text style={styles.mediaMenuTitle}>Agendar Mensagem</Text>
            </View>
            <Text style={{color: Colors.light.textMuted, marginBottom: 16}}>
               A próxima mensagem que você enviar neste cofre sairá exatamente no horário configurado.
            </Text>

            <TouchableOpacity style={{backgroundColor: Colors.light.surfaceLight, borderRadius: 8, padding: 16, borderWidth: 1, borderColor: Colors.light.border, marginBottom: 12, flexDirection: 'row', justifyContent: 'space-between'}} onPress={() => setShowDatePicker(true)}>
               <Text style={{color: scheduleDateObj ? Colors.light.text : Colors.light.textMuted}}>
                  {scheduleDateObj ? scheduleDateObj.toLocaleDateString() : 'Escolher Data...'}
               </Text>
               <Feather name="calendar" size={18} color={Colors.light.textMuted} />
            </TouchableOpacity>

            <TouchableOpacity style={{backgroundColor: Colors.light.surfaceLight, borderRadius: 8, padding: 16, borderWidth: 1, borderColor: Colors.light.border, marginBottom: 20, flexDirection: 'row', justifyContent: 'space-between'}} onPress={() => setShowTimePicker(true)}>
               <Text style={{color: scheduleDateObj ? Colors.light.text : Colors.light.textMuted}}>
                  {scheduleDateObj ? scheduleDateObj.toLocaleTimeString([], {hour: '2-digit', minute:'2-digit'}) : 'Escolher Horário...'}
               </Text>
               <Feather name="clock" size={18} color={Colors.light.textMuted} />
            </TouchableOpacity>
            
            {(showDatePicker || showTimePicker) && (
               <DateTimePicker
                 value={scheduleDateObj || new Date()}
                 mode={showDatePicker ? 'date' : 'time'}
                 is24Hour={true}
                 onChange={(event: any, date?: Date) => {
                    setShowDatePicker(false);
                    setShowTimePicker(false);
                    if (date) setScheduleDateObj(date);
                 }}
               />
            )}

            <View style={{flexDirection: 'row', gap: 12}}>
               <TouchableOpacity style={{flex: 1, padding: 16, borderRadius: 8, backgroundColor: Colors.light.surfaceLight, alignItems: 'center', borderWidth: 1, borderColor: Colors.light.border}} onPress={() => { setScheduleDateObj(null); setScheduleModalVisible(false); }}>
                  <Text style={{color: Colors.error, fontWeight: 'bold'}}>Remover</Text>
               </TouchableOpacity>

               <TouchableOpacity style={{flex: 1, padding: 16, borderRadius: 8, backgroundColor: Colors.primary, alignItems: 'center'}} onPress={() => {
                  if(!scheduleDateObj) return Alert.alert('Atenção', 'Preencha Data e Hora');
                  setScheduleModalVisible(false);
               }}>
                  <Text style={{color: '#fff', fontWeight: 'bold'}}>Confirmar</Text>
               </TouchableOpacity>
            </View>
          </View>
        </KeyboardAvoidingView>
      </Modal>

      {/* Modal para Convidar Contatos para Grupo/Palestra */}
      <RoomInviteModal
        visible={roomInviteModalVisible}
        roomId={id as string}
        roomName={(name as string) || 'Sala'}
        roomType={(roomType as string) || 'GROUP'}
        onClose={() => setRoomInviteModalVisible(false)}
      />

      {/* Modal para Escolher Papel do Convidado (Palestrante vs Ouvinte) */}
      <InviteRoleModal
        visible={inviteModalVisible}
        targetUserName={targetUserToInvite.name}
        actionType="INVITE"
        onClose={() => setInviteModalVisible(false)}
        onConfirm={async (selectedRole) => {
          setInviteModalVisible(false);
          try {
            await inviteUserToRoom(id as string, targetUserToInvite.id, selectedRole);
            Alert.alert(
              'Convite Enviado!',
              `Convite como ${selectedRole === 'SPEAKER' ? '🎤 Palestrante' : '🎧 Ouvinte'} enviado com sucesso!`
            );
          } catch (e: any) {
            Alert.alert('Aviso', 'Convite gerado localmente como ' + (selectedRole === 'SPEAKER' ? 'Palestrante' : 'Ouvinte'));
          }
        }}
      />

      {/* Modal para Enviar Cobrança / Conta com Checkout */}
      <SendChargeChatModal
        visible={chargeModalVisible}
        onClose={() => setChargeModalVisible(false)}
        onSend={handleSendPaymentRequest}
        defaultTable="01"
      />

    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: Colors.light.background },

  header: {
    flexDirection: 'row', alignItems: 'center',
    padding: Spacing.md, backgroundColor: Colors.light.surface,
    borderBottomWidth: 1, borderBottomColor: Colors.light.border,
  },
  backButton: { padding: Spacing.sm, marginRight: Spacing.xs },
  headerAvatarContainer: {
    marginRight: 10,
  },
  headerAvatar: {
    width: 38,
    height: 38,
    borderRadius: 19,
  },
  headerAvatarFallback: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: Colors.primary,
    justifyContent: 'center',
    alignItems: 'center',
  },
  headerAvatarText: {
    color: '#fff',
    fontSize: FontSize.md,
    fontWeight: 'bold',
  },
  headerInfo: { flex: 1 },
  headerName: { color: Colors.light.text, fontSize: FontSize.lg, fontWeight: '700' },
  headerStatus: { color: Colors.light.textMuted, fontSize: FontSize.xs, marginTop: 2 },
  headerStatusOnline: { color: Colors.success },
  headerActions: { flexDirection: 'row', gap: Spacing.sm },
  headerActionBtn: { padding: Spacing.sm },

  chatArea: { flex: 1 },
  messageList: { padding: Spacing.md, gap: Spacing.md, paddingBottom: Spacing.lg },

  messageWrapper: { flexDirection: 'row', marginBottom: Spacing.sm },
  messageWrapperMe: { justifyContent: 'flex-end' },
  messageWrapperOther: { justifyContent: 'flex-start' },
  messageGroup: { maxWidth: '80%' },

  messageAvatar: {
    width: 32, height: 32, borderRadius: 16,
    backgroundColor: Colors.secondary,
    justifyContent: 'center', alignItems: 'center',
    marginRight: Spacing.sm, alignSelf: 'flex-end',
  },
  messageAvatarText: { color: '#fff', fontSize: FontSize.sm, fontWeight: 'bold' },

  messageBubble: { padding: Spacing.md, borderRadius: BorderRadius.lg },
  messageBubbleMedia: { padding: 4, overflow: 'hidden' },
  messageBubbleMe: { backgroundColor: '#0ea5e9', borderBottomRightRadius: 4 },
  messageBubbleOther: {
    backgroundColor: '#ffffff', borderBottomLeftRadius: 4,
    borderWidth: 1, borderColor: '#e2e8f0',
  },

  // Location card styling
  locationContainer: {
    width: 220,
    gap: Spacing.md,
  },
  locationHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm,
  },
  locationIconCircle: {
    width: 40,
    height: 40,
    borderRadius: 20,
    justifyContent: 'center',
    alignItems: 'center',
  },
  locationIconCircleMe: {
    backgroundColor: 'rgba(255, 255, 255, 0.2)',
  },
  locationIconCircleOther: {
    backgroundColor: Colors.primary,
  },
  locationTextContainer: {
    flex: 1,
    gap: 2,
  },
  locationTitle: {
    fontSize: FontSize.md,
    fontWeight: '700',
  },
  locationAddress: {
    fontSize: FontSize.xs,
  },
  locationTextMe: {
    color: '#fff',
  },
  locationTextOther: {
    color: '#1e293b',
  },
  locationSubtextMe: {
    color: 'rgba(255,255,255,0.7)',
  },
  locationSubtextOther: {
    color: Colors.light.textSecondary,
  },
  locationActionLine: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingTop: Spacing.sm,
    borderTopWidth: 1,
  },
  locationActionLineMe: {
    borderTopColor: 'rgba(255, 255, 255, 0.2)',
  },
  locationActionLineOther: {
    borderTopColor: Colors.light.border,
  },
  locationActionText: {
    fontSize: FontSize.sm,
    fontWeight: '600',
  },
  locationActionTextMe: {
    color: '#fff',
  },
  locationActionTextOther: {
    color: Colors.primary,
  },

  // Media
  mediaImage: { width: 220, height: 180, borderRadius: BorderRadius.md },
  mediaVideo: { width: 220, height: 160, borderRadius: BorderRadius.md },

  // Audio
  audioBubble: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 4, paddingHorizontal: 4 },
  audioIconCircle: {
    width: 36, height: 36, borderRadius: 18,
    backgroundColor: Colors.primary, justifyContent: 'center', alignItems: 'center',
  },
  audioIconCirclePlaying: { backgroundColor: Colors.accent },
  audioWaveform: { flexDirection: 'row', alignItems: 'center', gap: 2, height: 28 },
  audioBar: { width: 3, borderRadius: 2 },
  audioLabel: { fontSize: FontSize.xs, maxWidth: 80 },

  messageText: { fontSize: FontSize.md, lineHeight: 22 },
  messageTextMe: { color: '#ffffff' },
  messageTextOther: { color: '#1e293b' },

  translationBox: { marginTop: Spacing.sm, paddingTop: Spacing.sm, borderTopWidth: 1 },
  translationBoxMe: { borderTopColor: 'rgba(255,255,255,0.2)' },
  translationBoxOther: { borderTopColor: Colors.light.border },
  translationLabel: { fontSize: FontSize.xs, opacity: 0.8, marginBottom: 2, fontWeight: '600' },

  messageFooter: { flexDirection: 'row', justifyContent: 'flex-end', alignItems: 'center', marginTop: 4, gap: 4 },
  messageTime: { fontSize: 10 },
  messageTimeMe: { color: 'rgba(255,255,255,0.7)' },
  messageTimeOther: { color: Colors.light.textMuted },
  messageStatus: { color: 'rgba(255,255,255,0.9)', fontSize: 10, fontWeight: 'bold' },

  actionPopover: {
    flexDirection: 'row', backgroundColor: Colors.light.surface,
    padding: Spacing.xs, borderRadius: BorderRadius.full,
    marginTop: 4, alignSelf: 'flex-start',
    borderWidth: 1, borderColor: Colors.light.border,
    shadowColor: '#000', shadowOpacity: 0.3, shadowRadius: 4, elevation: 4,
  },
  actionPopoverMe: { alignSelf: 'flex-end' },
  actionPopoverOther: {},
  actionBtn: { padding: Spacing.sm },

  // Input bar
  inputContainer: {
    flexDirection: 'row', alignItems: 'flex-end',
    padding: Spacing.md,
    paddingBottom: Platform.OS === 'ios' ? Spacing.xl : Spacing.md,
    backgroundColor: Colors.light.surface,
    borderTopWidth: 1, borderTopColor: Colors.light.border, gap: Spacing.sm,
  },
  inputAction: { padding: Spacing.sm, paddingBottom: 10 },
  textInput: {
    flex: 1, minHeight: 40, maxHeight: 100,
    backgroundColor: Colors.light.background,
    borderRadius: BorderRadius.lg,
    paddingHorizontal: Spacing.md, paddingTop: 12, paddingBottom: 12,
    color: Colors.light.text, fontSize: FontSize.md,
    borderWidth: 1, borderColor: Colors.light.border,
  },
  sendButton: {
    width: 44, height: 44, borderRadius: 22,
    backgroundColor: Colors.primary,
    justifyContent: 'center', alignItems: 'center',
  },
  sendButtonRecording: { backgroundColor: '#ef4444' },

  recordingBanner: {
    flexDirection: 'row', alignItems: 'center', gap: 6,
    backgroundColor: '#1f0000', paddingVertical: 6, paddingHorizontal: 16,
  },
  recordingBannerText: { color: '#ef4444', fontSize: FontSize.sm, fontWeight: '600' },

  // Fullscreen image
  fullscreenModal: {
    flex: 1, backgroundColor: 'rgba(0,0,0,0.95)',
    justifyContent: 'center', alignItems: 'center',
  },
  fullscreenImage: { width: '100%', height: '85%' },
  fullscreenClose: {
    position: 'absolute', top: 50, right: 20,
    backgroundColor: 'rgba(0,0,0,0.5)',
    borderRadius: 20, padding: 8,
  },

  // Media Menu Sheet
  mediaMenuOverlay: { flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(0,0,0,0.5)' },
  mediaMenuSheet: {
    backgroundColor: Colors.light.surface,
    borderTopLeftRadius: 20, borderTopRightRadius: 20,
    padding: Spacing.xl, paddingBottom: 40,
  },
  mediaMenuTitle: {
    color: Colors.light.text, fontSize: FontSize.lg, fontWeight: '700',
    marginBottom: Spacing.xl, textAlign: 'center',
  },
  mediaMenuGrid: { flexDirection: 'row', justifyContent: 'space-around', gap: Spacing.sm, flexWrap: 'wrap' },
  mediaMenuOption: { alignItems: 'center', gap: 6, minWidth: 60 },
  mediaMenuIcon: { width: 46, height: 46, borderRadius: 12, justifyContent: 'center', alignItems: 'center' },
  mediaMenuLabel: { color: Colors.light.textSecondary, fontSize: 11, fontWeight: '600', textAlign: 'center' },

  // Native call modal
  callModal: {
    flex: 1, backgroundColor: '#0a0a1a',
    justifyContent: 'center', alignItems: 'center', gap: 16,
  },
  callAvatar: {
    width: 120, height: 120, borderRadius: 60,
    backgroundColor: Colors.primary,
    justifyContent: 'center', alignItems: 'center',
    borderWidth: 4, borderColor: 'rgba(255,255,255,0.2)',
    marginBottom: 8,
  },
  callAvatarText: { color: '#fff', fontSize: 52, fontWeight: '800' },
  callName: { color: '#fff', fontSize: 28, fontWeight: '700' },
  callStatus: { color: 'rgba(255,255,255,0.7)', fontSize: 16, letterSpacing: 0.5 },
  callControls: {
    flexDirection: 'row', gap: 32, marginTop: 40,
    alignItems: 'center',
  },
  callBtnMute: {
    width: 60, height: 60, borderRadius: 30,
    backgroundColor: 'rgba(255,255,255,0.15)',
    justifyContent: 'center', alignItems: 'center',
  },
  callBtnHangup: {
    width: 72, height: 72, borderRadius: 36,
    backgroundColor: '#ef4444',
    justifyContent: 'center', alignItems: 'center',
  },
  listenerInputBlockedContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: '#E0F2FE',
    borderWidth: 1,
    borderColor: '#7DD3FC',
    borderRadius: BorderRadius.md,
    padding: Spacing.md,
    margin: Spacing.md,
  },
  listenerInputBlockedText: {
    flex: 1,
    fontSize: FontSize.xs,
    fontWeight: '700',
    color: '#0369A1',
    lineHeight: 18,
  },
});
