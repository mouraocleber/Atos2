import React, { useState, useEffect, useCallback, Component, useRef } from 'react';
import {
  View, Text, FlatList, TouchableOpacity, StyleSheet, TextInput,
  Alert, ActivityIndicator, RefreshControl, Modal, KeyboardAvoidingView,
  Platform, ScrollView, Image, Dimensions, Animated,
} from 'react-native';
import { Feather } from '@expo/vector-icons';
import { useLocalSearchParams, router, useFocusEffect } from 'expo-router';
import { Colors, Spacing, FontSize, BorderRadius } from '../../constants/theme';
import api, { SERVER_URL } from '../../services/api';
import { useAuth } from '../../contexts/AuthContext';
import { useLocalization } from '../../contexts/LocalizationContext';
import { translateText, translateBatch, formatLocalizedPrice, refreshExchangeRates } from '../../services/LiveTranslationService';
import { getSubscriptionStatus, getPlanLimits, SubscriptionStatusResponse } from '../../services/subscription';
import { useOnboarding } from '../../contexts/OnboardingContext';
import CoachMark from '../../components/CoachMark';
import CachedImage from '../../components/CachedImage';
import * as ImagePicker from 'expo-image-picker';

const SCREEN_WIDTH = Dimensions.get('window').width;
const SCREEN_HEIGHT = Dimensions.get('window').height;
const MAX_PRODUCT_IMAGES = 3;

// ─── Tipagens ─────────────────────────────────────────────────────────────────
interface ProductUser {
  id: string;
  name: string;
  email?: string;
}

interface Product {
  id: string;
  userId: string;
  name: string;
  description?: string | null;
  price: number | string;
  category?: string | null;
  quantity?: number;
  stock?: number;
  status: 'ACTIVE' | 'INACTIVE' | 'DISCONTINUED';
  // imagem principal (legado)
  imageUrl?: string | null;
  // múltiplas imagens (novo)
  imageUrls?: string[] | null;
  // dados do vendedor
  user?: ProductUser | null;
  userName?: string | null;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────
function resolveUrl(path?: string | null): string | null {
  if (!path) return null;
  if (path.startsWith('http')) return path;
  return `${SERVER_URL}${path.startsWith('/') ? '' : '/'}${path}`;
}

/** Retorna array com até 3 URLs resolvidas para um produto */
function getProductImages(p: Product | null | undefined): string[] {
  if (!p) return [];
  const urls: string[] = [];

  // Prioridade: imageUrls (array)
  if (Array.isArray(p.imageUrls) && p.imageUrls.length > 0) {
    for (const u of p.imageUrls) {
      const resolved = resolveUrl(u);
      if (resolved) urls.push(resolved);
      if (urls.length >= MAX_PRODUCT_IMAGES) break;
    }
  }

  // Fallback: imageUrl singular
  if (urls.length === 0 && p.imageUrl) {
    const resolved = resolveUrl(p.imageUrl);
    if (resolved) urls.push(resolved);
  }

  return urls;
}

/** Nome do vendedor — tenta vários formatos */
function getSellerName(p: Product | null | undefined): string | null {
  if (!p) return null;
  return p.user?.name ?? p.userName ?? null;
}

// ─── Error Boundary ───────────────────────────────────────────────────────────
interface EBState { hasError: boolean; error?: string }
class ScreenErrorBoundary extends Component<{ children: React.ReactNode }, EBState> {
  constructor(props: any) {
    super(props);
    this.state = { hasError: false };
  }
  static getDerivedStateFromError(error: any): EBState {
    return { hasError: true, error: String(error?.message ?? error) };
  }
  componentDidCatch(error: any, info: any) {
    console.error('[Vitrine] Render error caught by boundary:', error, info);
  }
  render() {
    if (this.state.hasError) {
      return (
        <View style={styles.errorContainer}>
          <Feather name="alert-circle" size={48} color={Colors.error} />
          <Text style={styles.errorTitle}>Erro ao carregar a Vitrine</Text>
          <Text style={styles.errorMsg}>{this.state.error}</Text>
        </View>
      );
    }
    return this.props.children;
  }
}

// ─── Miniatura simples (com fallback de ícone) ────────────────────────────────
function SafeImage({ uri, style, resizeMode = 'cover' }: {
  uri: string; style: any; resizeMode?: 'cover' | 'contain' | 'stretch';
}) {
  return (
    <CachedImage
      url={uri}
      style={style}
      resizeMode={resizeMode as any}
      fallbackIcon={<Feather name="image" size={24} color={Colors.light.textMuted} />}
    />
  );
}

// ─── Thumbnail do card (1ª foto + badge de quantidade) ────────────────────────
function ProductThumb({ product, size = 72 }: { product: Product; size?: number }) {
  const images = getProductImages(product);
  const br = BorderRadius.sm;

  if (images.length === 0) {
    return (
      <View style={[styles.productThumb, { width: size, height: size, borderRadius: br }]}>
        <Feather name="shopping-bag" size={Math.round(size * 0.44)} color={Colors.light.textMuted} />
      </View>
    );
  }

  return (
    <View style={{ width: size, height: size, borderRadius: br, overflow: 'hidden' }}>
      <SafeImage uri={images[0]} style={{ width: size, height: size }} />
      {images.length > 1 && (
        <View style={styles.imageBadge}>
          <Feather name="camera" size={9} color="#fff" />
          <Text style={styles.imageBadgeText}>{images.length}</Text>
        </View>
      )}
    </View>
  );
}

// ─── Lightbox Modal ───────────────────────────────────────────────────────────
interface LightboxProps {
  visible: boolean;
  images: string[];
  initialIndex: number;
  onClose: () => void;
}

function LightboxModal({ visible, images, initialIndex, onClose }: LightboxProps) {
  const [currentIndex, setCurrentIndex] = useState(initialIndex);
  const fadeAnim = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    if (visible) {
      setCurrentIndex(initialIndex);
      Animated.timing(fadeAnim, { toValue: 1, duration: 220, useNativeDriver: true }).start();
    } else {
      fadeAnim.setValue(0);
    }
  }, [visible, initialIndex]);

  const goPrev = () => setCurrentIndex(i => Math.max(0, i - 1));
  const goNext = () => setCurrentIndex(i => Math.min(images.length - 1, i + 1));

  if (!visible || images.length === 0) return null;

  return (
    <Modal visible={visible} transparent animationType="none" statusBarTranslucent onRequestClose={onClose}>
      <Animated.View style={[styles.lightboxOverlay, { opacity: fadeAnim }]}>

        {/* Botão fechar */}
        <TouchableOpacity style={styles.lightboxClose} onPress={onClose} hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}>
          <View style={styles.lightboxCloseBtn}>
            <Feather name="x" size={22} color="#fff" />
          </View>
        </TouchableOpacity>

        {/* Contador */}
        {images.length > 1 && (
          <View style={styles.lightboxCounter}>
            <Text style={styles.lightboxCounterText}>{currentIndex + 1} / {images.length}</Text>
          </View>
        )}

        {/* Imagem principal */}
        <SafeImage
          uri={images[currentIndex]}
          resizeMode="contain"
          style={{ width: SCREEN_WIDTH, height: SCREEN_HEIGHT * 0.78 }}
        />

        {/* Navegação */}
        {images.length > 1 && (
          <View style={styles.lightboxNav}>
            <TouchableOpacity
              style={[styles.lightboxNavBtn, currentIndex === 0 && styles.lightboxNavBtnDisabled]}
              onPress={goPrev}
              disabled={currentIndex === 0}
            >
              <Feather name="chevron-left" size={26} color="#fff" />
            </TouchableOpacity>

            {/* Dots */}
            <View style={styles.lightboxDots}>
              {images.map((_, i) => (
                <TouchableOpacity key={i} onPress={() => setCurrentIndex(i)}>
                  <View style={[styles.dot, i === currentIndex && styles.dotActive]} />
                </TouchableOpacity>
              ))}
            </View>

            <TouchableOpacity
              style={[styles.lightboxNavBtn, currentIndex === images.length - 1 && styles.lightboxNavBtnDisabled]}
              onPress={goNext}
              disabled={currentIndex === images.length - 1}
            >
              <Feather name="chevron-right" size={26} color="#fff" />
            </TouchableOpacity>
          </View>
        )}
      </Animated.View>
    </Modal>
  );
}

// ─── Galeria horizontal no modal de detalhe ───────────────────────────────────
function ProductGallery({ images, onImagePress }: {
  images: string[];
  onImagePress: (index: number) => void;
}) {
  if (images.length === 0) {
    return (
      <View style={styles.galleryEmpty}>
        <Feather name="image" size={36} color={Colors.light.textMuted} />
      </View>
    );
  }

  if (images.length === 1) {
    return (
      <TouchableOpacity onPress={() => onImagePress(0)} activeOpacity={0.85} style={styles.gallerySingle}>
        <SafeImage uri={images[0]} style={{ width: '100%', height: '100%' }} />
        <View style={styles.galleryTapHint}>
          <Feather name="zoom-in" size={14} color="#fff" />
          <Text style={styles.galleryTapHintText}>Ampliar</Text>
        </View>
      </TouchableOpacity>
    );
  }

  return (
    <View>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.galleryScroll} contentContainerStyle={{ gap: 8, paddingHorizontal: 4 }}>
        {images.map((uri, index) => (
          <TouchableOpacity key={index} onPress={() => onImagePress(index)} activeOpacity={0.85}>
            <View style={styles.galleryItem}>
              <SafeImage uri={uri} style={{ width: '100%', height: '100%' }} />
              <View style={styles.galleryIndexBadge}>
                <Feather name="zoom-in" size={10} color="#fff" />
              </View>
            </View>
          </TouchableOpacity>
        ))}
      </ScrollView>
      <Text style={styles.galleryHint}>Toque em uma foto para ampliar</Text>
    </View>
  );
}

// ─── Tela interna ─────────────────────────────────────────────────────────────
function MarketplaceScreenInner() {
  const { user } = useAuth();
  const { language } = useLocalization();
  const { isCoachDone, markCoachDone } = useOnboarding();
  const [coachVisible, setCoachVisible] = useState(false);

  // Refs para os alvos do tutorial
  const modeToggleRef   = useRef<View>(null);
  const searchRef       = useRef<View>(null);
  const productListRef  = useRef<View>(null);
  const fabRef          = useRef<View>(null);

  useFocusEffect(
    React.useCallback(() => {
      if (!isCoachDone('products')) {
        const t = setTimeout(() => setCoachVisible(true), 500);
        return () => clearTimeout(t);
      }
    }, [isCoachDone])
  );

  // Parâmetros de navegação — recebidos ao vir do chat ("MENU")
  const params = useLocalSearchParams<{ sellerId?: string; sellerName?: string }>();
  const [sellerFilter, setSellerFilter] = useState<{ id: string; name: string } | null>(
    params.sellerId ? { id: params.sellerId, name: params.sellerName || 'Estabelecimento' } : null
  );

  // Sincroniza filtro sempre que o usuário clicar em MENU a partir de qualquer chat
  useEffect(() => {
    if (params.sellerId) {
      setSellerFilter({ id: params.sellerId, name: params.sellerName || 'Estabelecimento' });
      setMode('vitrine');
    }
  }, [params.sellerId, params.sellerName]);

  // Modo: 'vitrine' = mercado público | 'meus' = meus anúncios
  const [mode, setMode] = useState<'vitrine' | 'meus'>('vitrine');

  const [search, setSearch] = useState('');
  const [products, setProducts] = useState<Product[]>([]);
  const [myProducts, setMyProducts] = useState<Product[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingMy, setLoadingMy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  // Detail modal
  const [productModal, setProductModal] = useState(false);
  const [selectedProduct, setSelectedProduct] = useState<Product | null>(null);
  const [translatedFields, setTranslatedFields] = useState<Record<string, { name?: string; category?: string; description?: string }>>({});

  const userProfileLang = user?.preferredLanguage || (user as any)?.preferred_language || (user as any)?.language || '';
  const viewerLanguage = (language && language !== 'pt-BR') ? language : (userProfileLang || language || 'pt-BR');
  const isPortuguese = viewerLanguage.toLowerCase().startsWith('pt') && !viewerLanguage.toLowerCase().startsWith('pt-pt');
  const [, setRatesTick] = useState(0);

  useEffect(() => {
    refreshExchangeRates().then(() => setRatesTick(t => t + 1));
  }, []);

  // Lightbox
  const [lightboxVisible, setLightboxVisible] = useState(false);
  const [lightboxImages, setLightboxImages] = useState<string[]>([]);
  const [lightboxIndex, setLightboxIndex] = useState(0);

  // Reserve modal
  const [reserveModal, setReserveModal] = useState(false);
  const [resDate, setResDate] = useState('');
  const [resTime, setResTime] = useState('');
  const [resObs, setResObs] = useState('');
  const [actionLoading, setActionLoading] = useState(false);

  // Review modal
  const [reviewModal, setReviewModal] = useState(false);
  const [reviewRating, setReviewRating] = useState('5');
  const [reviewComment, setReviewComment] = useState('');

  // Report modal
  const [reportModal, setReportModal] = useState(false);
  const [reportDesc, setReportDesc] = useState('');

  // Create modal
  const [createModal, setCreateModal] = useState(false);
  const [createTab, setCreateTab] = useState<'single' | 'bulk'>('single');
  const [subStatus, setSubStatus] = useState<SubscriptionStatusResponse | null>(null);
  const [newProdName, setNewProdName] = useState('');
  const [newProdPrice, setNewProdPrice] = useState('');
  const [newProdDesc, setNewProdDesc] = useState('');
  const [newProdCat, setNewProdCat] = useState('');
  const [newProdImage, setNewProdImage] = useState<string | null>(null);
  const [isCreating, setIsCreating] = useState(false);

  // Cadastro em lote de vários itens no MENU
  interface BulkRow {
    id: string;
    name: string;
    price: string;
    category: string;
    description: string;
  }
  const makeEmptyRow = (idx = 0): BulkRow => ({
    id: `row_${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 6)}`,
    name: '',
    price: '',
    category: '',
    description: '',
  });
  const [bulkDefaultCat, setBulkDefaultCat] = useState('Pratos Principais');
  const [bulkRows, setBulkRows] = useState<BulkRow[]>(() => [makeEmptyRow(1), makeEmptyRow(2), makeEmptyRow(3)]);
  const [bulkPasteVisible, setBulkPasteVisible] = useState(false);
  const [bulkPasteText, setBulkPasteText] = useState('');
  const [bulkProgress, setBulkProgress] = useState<{ done: number; total: number } | null>(null);


  // Tradução automática em tempo real (em lote paralelo ultrarrápido < 0.5s) para o idioma do visitante
  useEffect(() => {
    const list = mode === 'vitrine' ? products : myProducts;
    if (!list || list.length === 0) return;
    if (isPortuguese) {
      setTranslatedFields({});
      return;
    }

    let isMounted = true;
    const translateCatalog = async () => {
      try {
        // Traduz em blocos paralelos de 8 produtos por chamada em lote (instantâneo)
        const CHUNK_SIZE = 8;
        const chunks: Product[][] = [];
        for (let i = 0; i < list.length; i += CHUNK_SIZE) {
          chunks.push(list.slice(i, i + CHUNK_SIZE));
        }

        await Promise.all(
          chunks.map(async (chunk) => {
            const flatTexts: string[] = [];
            chunk.forEach((p) => {
              flatTexts.push(p.name || '');
              flatTexts.push(p.category || '');
              flatTexts.push(p.description || '');
            });

            const translatedFlat = await translateBatch(flatTexts, viewerLanguage);
            const chunkUpdates: Record<string, { name?: string; category?: string; description?: string }> = {};
            chunk.forEach((p, idx) => {
              const base = idx * 3;
              chunkUpdates[p.id] = {
                name: translatedFlat[base] || p.name || undefined,
                category: translatedFlat[base + 1] || p.category || undefined,
                description: translatedFlat[base + 2] || p.description || undefined,
              };
            });

            if (isMounted) {
              setTranslatedFields((prev) => ({ ...prev, ...chunkUpdates }));
            }
          })
        );
      } catch (err) {
        console.warn('[Vitrine] Erro na tradução em lote:', err);
      }
    };
    translateCatalog();
    return () => { isMounted = false; };
  }, [products, myProducts, mode, viewerLanguage, isPortuguese]);

  // ─── Carregamento ────────────────────────────────────────────────────────────
  const loadMarketplace = useCallback(async () => {
    try {
      const response = await api.get('/products/marketplace');
      const raw = response?.data?.data?.products ?? response?.data?.data;
      setProducts(Array.isArray(raw) ? raw : []);
    } catch (e: any) {
      console.warn('[Vitrine] loadMarketplace error:', e?.message);
      setProducts([]);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  const loadMyProducts = useCallback(async () => {
    setLoadingMy(true);
    try {
      const response = await api.get('/products');
      const raw = response?.data?.data?.products ?? response?.data?.data;
      setMyProducts(Array.isArray(raw) ? raw : []);
    } catch (e: any) {
      console.warn('[Vitrine] loadMyProducts error:', e?.message);
      setMyProducts([]);
    } finally {
      setLoadingMy(false);
      setRefreshing(false);
    }
  }, []);

  const refreshSubscriptionStatus = useCallback(async () => {
    try {
      const s = await getSubscriptionStatus();
      setSubStatus(s);
    } catch {}
  }, []);

  useFocusEffect(
    useCallback(() => {
      refreshSubscriptionStatus();
    }, [refreshSubscriptionStatus])
  );

  const activePlan = subStatus?.plan || (user?.plan as 'FREE' | 'PRO' | 'BUSINESS' | undefined) || 'FREE';
  const planLimits = getPlanLimits(activePlan);
  const menuItemsCount = subStatus?.menuItemsCount ?? myProducts.length;

  useEffect(() => { loadMarketplace(); }, []);

  useEffect(() => {
    if (mode === 'meus') {
      loadMyProducts();
      refreshSubscriptionStatus();
    }
  }, [mode]);

  const onRefresh = () => {
    setRefreshing(true);
    if (mode === 'vitrine') loadMarketplace();
    else loadMyProducts();
  };

  // ─── Lightbox helpers ─────────────────────────────────────────────────────
  const openLightbox = (images: string[], index: number) => {
    setLightboxImages(images);
    setLightboxIndex(index);
    setLightboxVisible(true);
  };

  // ─── Ações ───────────────────────────────────────────────────────────────────
  const openPlansModal = () => {
    setCreateModal(false);
    router.push({ pathname: '/(tabs)/settings', params: { openPlans: 'true' } } as any);
  };

  const handleOpenCreate = async () => {
    let latest = subStatus;
    try {
      latest = await getSubscriptionStatus();
      setSubStatus(latest);
    } catch {}

    const planNow = latest?.plan || activePlan;
    const limitsNow = getPlanLimits(planNow);
    const countNow = latest?.menuItemsCount ?? menuItemsCount;

    if (planNow === 'FREE' || limitsNow.menuMaxItems === 0) {
      Alert.alert(
        'Vitrine / MENU Exclusivo',
        'No plano FREE a vitrine é apenas para visualização. Assine o plano PRO (até 100 itens) ou BUSINESS (ilimitado + lote) para cadastrar seu MENU.',
        [
          { text: 'Agora não', style: 'cancel' },
          { text: 'Ver Planos', onPress: openPlansModal },
        ]
      );
      return;
    }

    if (limitsNow.menuMaxItems !== null && countNow >= limitsNow.menuMaxItems) {
      Alert.alert(
        'Limite do Plano PRO Atingido',
        `Você atingiu o limite de ${limitsNow.menuMaxItems} itens no MENU do plano PRO. Faça upgrade para o plano BUSINESS para ter itens ilimitados e importação em lote.`,
        [
          { text: 'Agora não', style: 'cancel' },
          { text: 'Assinar BUSINESS', onPress: openPlansModal },
        ]
      );
      return;
    }

    if (!limitsNow.allowBulkImport) {
      setCreateTab('single');
    }
    setCreateModal(true);
  };

  const handlePickImage = async () => {
    const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!perm.granted) return Alert.alert('Permissão', 'Falta permissão de acesso à galeria.');
    const result = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], quality: 0.8, allowsEditing: true, aspect: [4, 3] });
    if (!result.canceled && result.assets && result.assets[0]) {
      setNewProdImage(result.assets[0].uri);
    }
  };

  const handleRemoveImage = () => {
    setNewProdImage(null);
  };

  const handleCreateProduct = async () => {
    if (!newProdName.trim() || !newProdPrice.trim()) {
      return Alert.alert('Atenção', 'Nome do produto e Valor são obrigatórios.');
    }
    setIsCreating(true);
    try {
      const formData = new FormData();
      formData.append('name', newProdName.trim());
      formData.append('price', newProdPrice.trim().replace(',', '.'));
      if (newProdCat.trim()) formData.append('category', newProdCat.trim());
      if (newProdDesc.trim()) formData.append('description', newProdDesc.trim());

      // Envia 1 imagem única com suporte universal (Web e Mobile)
      if (newProdImage) {
        if (Platform.OS === 'web') {
          const resp = await fetch(newProdImage);
          const blob = await resp.blob();
          formData.append('image', blob, `product_${Date.now()}.jpg`);
        } else {
          formData.append('image', {
            uri: newProdImage,
            name: `product_${Date.now()}.jpg`,
            type: 'image/jpeg',
          } as any);
        }
      }

      await api.post('/products', formData, {
        headers: { 'Content-Type': 'multipart/form-data' },
      });

      Alert.alert('Sucesso! 🎉', 'Produto anunciado com sucesso na vitrine!');
      setCreateModal(false);
      setNewProdName('');
      setNewProdPrice('');
      setNewProdDesc('');
      setNewProdCat('');
      setNewProdImage(null);
      loadMarketplace();
      if (mode === 'meus') loadMyProducts();
      refreshSubscriptionStatus();
    } catch (err: any) {
      console.error('[Vitrine] Erro ao cadastrar produto:', err?.response?.data || err?.message);
      const code = err?.response?.data?.code;
      const msg = err?.response?.data?.message || 'Não foi possível publicar o produto.';
      if (code === 'PLAN_UPGRADE_REQUIRED' || code === 'PLAN_LIMIT_REACHED') {
        Alert.alert('Limite do Plano', msg, [
          { text: 'Fechar', style: 'cancel' },
          { text: 'Ver Planos', onPress: openPlansModal },
        ]);
      } else {
        Alert.alert('Erro', msg);
      }
    } finally {
      setIsCreating(false);
    }
  };

  // ─── Cadastro rápido em lote (Vários Itens no MENU) ──────────────────────────
  const normalizePriceString = (raw: string): number => {
    let clean = raw.replace(/R\$|\s/gi, '').trim();
    if (clean.includes(',') && clean.includes('.')) {
      clean = clean.replace(/\./g, '').replace(',', '.');
    } else if (clean.includes(',')) {
      clean = clean.replace(',', '.');
    }
    return parseFloat(clean);
  };

  const handleParseBulkText = () => {
    const lines = bulkPasteText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);

    if (lines.length === 0) {
      return Alert.alert('Atenção', 'Cole pelo menos uma linha com nome e preço.');
    }

    const parsed: BulkRow[] = [];
    lines.forEach((line, idx) => {
      // Suporta: "Item | 25.00 | Categoria | Descrição" ou ";" ou TAB (Excel)
      if (line.includes('|') || line.includes(';') || line.includes('\t')) {
        const sep = line.includes('|') ? '|' : line.includes('\t') ? '\t' : ';';
        const parts = line.split(sep).map((p) => p.trim());
        const name = parts[0] || '';
        const priceNum = normalizePriceString(parts[1] || '');
        const category = parts[2] || '';
        const description = parts[3] || '';
        if (name) {
          parsed.push({
            id: `imp_${Date.now()}_${idx}`,
            name,
            price: !isNaN(priceNum) ? priceNum.toFixed(2) : (parts[1] || '').replace(/[^\d.,]/g, ''),
            category,
            description,
          });
        }
        return;
      }

      // Suporta: "Caipirinha de Limão - R$ 28,00" ou "Moqueca Baiana 89,90"
      const match = line.match(/^(.+?)[\s\-–:]+(?:R\$\s*)?(\d{1,6}(?:[.,]\d{1,2})?)\s*$/i);
      if (match) {
        const name = match[1].replace(/[\-–:\s]+$/, '').trim();
        const priceNum = normalizePriceString(match[2]);
        if (name) {
          parsed.push({
            id: `imp_${Date.now()}_${idx}`,
            name,
            price: !isNaN(priceNum) ? priceNum.toFixed(2) : match[2],
            category: '',
            description: '',
          });
        }
        return;
      }

      // Fallback: linha só com o nome (usuário completa o valor na lista)
      parsed.push({
        id: `imp_${Date.now()}_${idx}`,
        name: line,
        price: '',
        category: '',
        description: '',
      });
    });

    if (parsed.length === 0) {
      return Alert.alert('Aviso', 'Não foi possível identificar itens no texto colado.');
    }

    const existingFilled = bulkRows.filter((r) => r.name.trim() || r.price.trim());
    setBulkRows([...existingFilled, ...parsed]);
    setBulkPasteText('');
    setBulkPasteVisible(false);
    Alert.alert('Lista Importada!', `${parsed.length} itens adicionados para conferência. Toque em "Publicar Tudo" para salvar.`);
  };

  const updateBulkRow = (rowId: string, field: keyof BulkRow, value: string) => {
    setBulkRows((prev) => prev.map((r) => (r.id === rowId ? { ...r, [field]: value } : r)));
  };

  const removeBulkRow = (rowId: string) => {
    setBulkRows((prev) => {
      const filtered = prev.filter((r) => r.id !== rowId);
      return filtered.length > 0 ? filtered : [makeEmptyRow(1)];
    });
  };

  const addBulkRows = (count: number) => {
    setBulkRows((prev) => [
      ...prev,
      ...Array.from({ length: count }, (_, i) => makeEmptyRow(prev.length + i + 1)),
    ]);
  };

  const handleCreateBulkProducts = async () => {
    if (!planLimits.allowBulkImport) {
      return Alert.alert(
        'Recurso do Plano BUSINESS',
        'A importação em lote (⚡ Vários Itens) está disponível apenas no plano BUSINESS (R$ 99,90/mês).',
        [
          { text: 'Agora não', style: 'cancel' },
          { text: 'Ver Planos', onPress: openPlansModal },
        ]
      );
    }

    const activeRows = bulkRows.filter((r) => r.name.trim() || r.price.trim());
    if (activeRows.length === 0) {
      return Alert.alert('Atenção', 'Preencha pelo menos 1 item com Nome e Valor.');
    }

    for (let i = 0; i < activeRows.length; i++) {
      const r = activeRows[i];
      if (!r.name.trim()) {
        return Alert.alert('Atenção', `Falta o nome do item #${i + 1}.`);
      }
      const pNum = normalizePriceString(r.price);
      if (isNaN(pNum) || pNum < 0) {
        return Alert.alert('Atenção', `Informe um valor válido para "${r.name}".`);
      }
    }

    setIsCreating(true);
    setBulkProgress({ done: 0, total: activeRows.length });

    const failedRows: BulkRow[] = [];
    let successCount = 0;
    const BATCH_SIZE = 3;

    try {
      for (let i = 0; i < activeRows.length; i += BATCH_SIZE) {
        const batch = activeRows.slice(i, i + BATCH_SIZE);
        const results = await Promise.allSettled(
          batch.map((r) =>
            api.post('/products', {
              name: r.name.trim(),
              price: normalizePriceString(r.price),
              category: (r.category.trim() || bulkDefaultCat.trim() || 'Gerais'),
              description: r.description.trim() || undefined,
              isBulk: true,
            })
          )
        );

        results.forEach((res, idx) => {
          if (res.status === 'fulfilled') {
            successCount++;
          } else {
            failedRows.push(batch[idx]);
          }
        });

        setBulkProgress({ done: Math.min(i + batch.length, activeRows.length), total: activeRows.length });
      }

      loadMarketplace();
      if (mode === 'meus') loadMyProducts();
      refreshSubscriptionStatus();

      if (failedRows.length === 0) {
        Alert.alert('Cardápio Publicado! 🎉', `${successCount} itens adicionados ao seu MENU com sucesso!`);
        setBulkRows([makeEmptyRow(1), makeEmptyRow(2), makeEmptyRow(3)]);
        setCreateModal(false);
      } else {
        setBulkRows(failedRows);
        Alert.alert(
          'Publicação Parcial',
          `${successCount} itens foram salvos, mas ${failedRows.length} falharam. Eles permaneceram na lista para você tentar novamente.`
        );
      }
    } finally {
      setIsCreating(false);
      setBulkProgress(null);
    }
  };

  const handleDeleteProduct = (productId: string, productName: string) => {
    Alert.alert(
      'Excluir Anúncio',
      `Deseja remover "${productName}" da vitrine?`,
      [
        { text: 'Cancelar', style: 'cancel' },
        {
          text: 'Excluir',
          style: 'destructive',
          onPress: async () => {
            try {
              await api.delete(`/products/${productId}`);
              Alert.alert('Removido', 'Anúncio excluído com sucesso.');
              loadMyProducts();
              loadMarketplace();
            } catch (e: any) {
              Alert.alert('Erro', e?.response?.data?.message || 'Não foi possível excluir.');
            }
          },
        },
      ]
    );
  };

  const openProduct = (p: Product) => {
    setSelectedProduct(p);
    setProductModal(true);
  };

  const handleReserve = async () => {
    if (!resDate || !resTime) return Alert.alert('Atenção', 'Data e Hora são obrigatórios');
    setActionLoading(true);
    try {
      await api.post(`/products/${selectedProduct?.id}/reserve`, {
        reservationDate: resDate, reservationTime: resTime, observation: resObs
      });
      Alert.alert('Sucesso 🎉', 'Reserva realizada! Valor debitado de sua carteira.');
      setReserveModal(false);
      setProductModal(false);
      loadMarketplace();
    } catch (e: any) {
      Alert.alert('Erro', e?.response?.data?.message || 'Erro ao reservar produto.');
    } finally {
      setActionLoading(false);
    }
  };

  const handleReview = async () => {
    if (!reviewComment) return Alert.alert('Atenção', 'Escreva um comentário');
    setActionLoading(true);
    try {
      await api.post('/products/reviews', {
        productId: selectedProduct?.id, rating: parseInt(reviewRating), comment: reviewComment
      });
      Alert.alert('Sucesso', 'Sua avaliação foi registrada!');
      setReviewModal(false);
    } catch (e: any) {
      Alert.alert('Acesso Negado', e?.response?.data?.message || 'Você só pode avaliar produtos que reservou e concluiu.');
    } finally {
      setActionLoading(false);
    }
  };

  const handleReport = async () => {
    if (!reportDesc) return Alert.alert('Atenção', 'Descreva o motivo');
    setActionLoading(true);
    try {
      await api.post('/reports', {
        productId: selectedProduct?.id, reportType: 'OTHER', description: reportDesc
      });
      Alert.alert('Sucesso', 'Denúncia registrada. Nosso sistema de proteção avaliará este produto.');
      setReportModal(false);
      setProductModal(false);
      loadMarketplace();
    } catch (e: any) {
      Alert.alert('Aviso', e?.response?.data?.message || 'Erro ao reportar');
    } finally {
      setActionLoading(false);
    }
  };

  // ─── Dados filtrados ─────────────────────────────────────────────────────────
  const searchLower = search.toLowerCase().trim();
  const source = mode === 'vitrine' ? products : myProducts;
  const filtered = source.filter(p => {
    if (!p) return false;
    // Filtro por vendedor (vindo da navegação do chat)
    if (sellerFilter) {
      const matchesSellerId = p.userId === sellerFilter.id || p.user?.id === sellerFilter.id;
      if (!matchesSellerId) return false;
    }
    // Filtro por busca de texto
    if (!searchLower) return true;
    const inName = (p.name || '').toLowerCase().includes(searchLower);
    const inDesc = (p.description || '').toLowerCase().includes(searchLower);
    const inCategory = (p.category || '').toLowerCase().includes(searchLower);
    const sellerName = getSellerName(p) || '';
    const inSeller = sellerName.toLowerCase().includes(searchLower);
    return inName || inDesc || inCategory || inSeller;
  });

  // ─── Renderização de cards ───────────────────────────────────────────────────
  const renderProduct = ({ item }: { item: Product }) => {
    const sellerName = getSellerName(item);
    const trans = translatedFields[item.id];
    const displayName = trans?.name || item.name;
    const displayCategory = trans?.category || item.category;
    const displayDesc = trans?.description || item.description;
    const displayPrice = formatLocalizedPrice(item.price, viewerLanguage);

    return (
      <TouchableOpacity
        style={styles.productCard}
        activeOpacity={0.7}
        onPress={() => openProduct(item)}
      >
        <ProductThumb product={item} size={72} />

        <View style={styles.productInfo}>
          <Text style={styles.productName}>{displayName}</Text>

          {/* Categoria + vendedor */}
          <View style={{ flexDirection: 'row', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
            {!!displayCategory && (
              <Text style={styles.productCategory}>{displayCategory}</Text>
            )}
            {!!sellerName && mode === 'vitrine' && (
              <View style={styles.sellerBadge}>
                <Feather name="user" size={9} color={Colors.primary} />
                <Text style={styles.sellerBadgeText} numberOfLines={1}>{sellerName}</Text>
              </View>
            )}
          </View>

          {!!displayDesc && (
            <Text style={styles.productDescription} numberOfLines={1}>{displayDesc}</Text>
          )}

          <View style={styles.productFooter}>
            <View style={{ flexDirection: 'row', gap: 6, alignItems: 'baseline', flexWrap: 'wrap' }}>
              <Text style={styles.productPrice}>{displayPrice}</Text>
              {!isPortuguese && (
                <Text style={{ fontSize: 11, color: Colors.light.textMuted }}>
                  ({formatLocalizedPrice(item.price, 'pt-BR')})
                </Text>
              )}
            </View>
            <Text style={styles.productStock}>Estoque: {item.stock ?? item.quantity ?? 1}</Text>
          </View>
        </View>

        {/* Botão excluir nos Meus Produtos */}
        {mode === 'meus' && item.userId === user?.id && (
          <TouchableOpacity
            style={styles.deleteBtn}
            onPress={() => handleDeleteProduct(item.id, item.name)}
            hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
          >
            <Feather name="trash-2" size={18} color={Colors.error} />
          </TouchableOpacity>
        )}
      </TouchableOpacity>
    );
  };

  const isListLoading = mode === 'vitrine' ? loading : loadingMy;
  const selectedImages = selectedProduct ? getProductImages(selectedProduct) : [];

  // ─── JSX ─────────────────────────────────────────────────────────────────────
  return (
    <View style={styles.container}>

      {/* Banner de MENU do Estabelecimento (quando vindo do chat ou QR Code) */}
      {sellerFilter && (
        <View style={styles.sellerFilterBanner}>
          <Feather name="book-open" size={14} color={Colors.primary} />
          <Text style={styles.sellerFilterText} numberOfLines={1}>
            MENU • <Text style={{ fontWeight: '800' }}>{sellerFilter.name}</Text>
          </Text>
          <TouchableOpacity
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              gap: 4,
              backgroundColor: Colors.primary,
              paddingHorizontal: 10,
              paddingVertical: 5,
              borderRadius: 14,
              marginRight: 6,
            }}
            onPress={() => {
              router.push({
                pathname: '/chat/[id]',
                params: { id: sellerFilter.id, name: sellerFilter.name },
              });
            }}
          >
            <Feather name="message-circle" size={12} color="#fff" />
            <Text style={{ color: '#fff', fontSize: 11, fontWeight: '700' }}>Chat</Text>
          </TouchableOpacity>
          <TouchableOpacity
            onPress={() => { setSellerFilter(null); router.setParams({ sellerId: undefined, sellerName: undefined }); }}
            hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
          >
            <Feather name="x" size={16} color={Colors.primary} />
          </TouchableOpacity>
        </View>
      )}

      {/* Toggle Vitrine / Meus Produtos */}
      <View ref={modeToggleRef} style={styles.modeToggleRow}>
        <TouchableOpacity
          style={[styles.modeBtn, mode === 'vitrine' && styles.modeBtnActive]}
          onPress={() => setMode('vitrine')}
        >
          <Feather name="shopping-bag" size={14} color={mode === 'vitrine' ? '#fff' : Colors.primary} />
          <Text style={[styles.modeBtnText, mode === 'vitrine' && styles.modeBtnTextActive]}>
            Vitrine Pública
          </Text>
        </TouchableOpacity>
        <TouchableOpacity
          style={[styles.modeBtn, mode === 'meus' && styles.modeBtnActive]}
          onPress={() => setMode('meus')}
        >
          <Feather name="package" size={14} color={mode === 'meus' ? '#fff' : Colors.primary} />
          <Text style={[styles.modeBtnText, mode === 'meus' && styles.modeBtnTextActive]}>
            Meus Produtos
          </Text>
        </TouchableOpacity>
      </View>

      {/* Barra de Status do Plano no MENU (somente em Meus Produtos) */}
      {mode === 'meus' && (
        <View
          style={{
            marginHorizontal: Spacing.md,
            marginBottom: Spacing.sm,
            paddingHorizontal: 12,
            paddingVertical: 8,
            borderRadius: BorderRadius.md,
            backgroundColor: activePlan === 'FREE' ? '#FEF2F2' : activePlan === 'BUSINESS' ? '#FEF3C7' : '#EFF6FF',
            borderWidth: 1,
            borderColor: activePlan === 'FREE' ? '#FECACA' : activePlan === 'BUSINESS' ? '#FCD34D' : '#BFDBFE',
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'space-between',
          }}
        >
          <View style={{ flex: 1 }}>
            <Text style={{ fontSize: 12, fontWeight: '800', color: activePlan === 'FREE' ? '#991B1B' : activePlan === 'BUSINESS' ? '#92400E' : '#1E40AF' }}>
              {activePlan === 'FREE'
                ? 'Plano FREE • Vitrine desabilitada para anúncios'
                : activePlan === 'PRO'
                ? `Plano PRO • MENU: ${menuItemsCount} / ${planLimits.menuMaxItems} itens`
                : `Plano BUSINESS • MENU Ilimitado (${menuItemsCount} itens)`}
            </Text>
            <Text style={{ fontSize: 11, color: Colors.light.textSecondary }}>
              {activePlan === 'FREE'
                ? 'Assine PRO ou BUSINESS para publicar seu cardápio'
                : activePlan === 'PRO'
                ? 'Para importação em lote e itens ilimitados, mude para BUSINESS'
                : 'Importação em lote e palavras em destaque liberadas'}
            </Text>
          </View>
          {activePlan !== 'BUSINESS' && (
            <TouchableOpacity
              onPress={openPlansModal}
              style={{ backgroundColor: Colors.primary, paddingHorizontal: 10, paddingVertical: 6, borderRadius: BorderRadius.full }}
            >
              <Text style={{ color: '#fff', fontSize: 11, fontWeight: '800' }}>Upgrade</Text>
            </TouchableOpacity>
          )}
        </View>
      )}

      {/* Barra de Busca */}
      <View ref={searchRef} style={styles.searchContainer}>
        <View style={styles.searchInputWrapper}>
          <Feather name="search" size={20} color={Colors.light.textMuted} style={styles.searchIcon} />
          <TextInput
            style={styles.searchInput}
            placeholder={sellerFilter ? `Filtrar produtos de ${sellerFilter.name}...` : mode === 'vitrine' ? 'Produto, categoria ou vendedor...' : 'Buscar nos seus anúncios...'}
            placeholderTextColor={Colors.light.textMuted}
            value={search}
            onChangeText={setSearch}
          />
          {!!search && (
            <TouchableOpacity onPress={() => setSearch('')} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
              <Feather name="x-circle" size={18} color={Colors.light.textMuted} />
            </TouchableOpacity>
          )}
        </View>
      </View>

      {/* Lista */}
      <View ref={productListRef} style={{ flex: 1 }}>
        {isListLoading ? (
          <ActivityIndicator color={Colors.primary} style={{ marginTop: 40 }} />
        ) : (
          <FlatList
            data={filtered}
            keyExtractor={(item, index) => item?.id ?? String(index)}
            renderItem={renderProduct}
            contentContainerStyle={styles.listContent}
            refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
            ListEmptyComponent={
              <View style={styles.emptyContainer}>
                <Feather name="box" size={48} color={Colors.light.textMuted} />
                <Text style={styles.emptyTitle}>
                  {sellerFilter ? 'Sem Anúncios' : search ? 'Nenhum resultado' : mode === 'vitrine' ? 'Vitrine Vazia' : 'Sem Anúncios'}
                </Text>
                <Text style={styles.emptySubtitle}>
                  {sellerFilter
                    ? `${sellerFilter.name} ainda não tem produtos na vitrine.`
                    : search
                      ? `Nenhum produto ou vendedor encontrado para "${search}"`
                      : mode === 'vitrine'
                        ? 'Nenhum anúncio disponível no momento'
                        : 'Você ainda não publicou nenhum produto. Toque no + para começar!'
                  }
                </Text>
              </View>
            }
          />
        )}
      </View>

      {/* FAB — adicionar produto */}
      <TouchableOpacity ref={fabRef} style={styles.fab} onPress={handleOpenCreate}>
        <Feather name="plus" size={24} color="#fff" />
      </TouchableOpacity>

      {/* ═══════════ MODAIS ═══════════ */}

      {/* Detail */}
      <Modal visible={productModal} transparent animationType="slide">
        <View style={styles.modalOverlay}>
          <View style={[styles.modalContent, { paddingHorizontal: 0, paddingTop: 0, overflow: 'hidden' }]}>
            {/* Fechar */}
            <TouchableOpacity
              style={styles.detailCloseBtn}
              onPress={() => setProductModal(false)}
            >
              <View style={styles.detailCloseBtnInner}>
                <Feather name="x" size={20} color={Colors.light.textMuted} />
              </View>
            </TouchableOpacity>

            <ScrollView showsVerticalScrollIndicator={false}>
              {/* Galeria de fotos */}
              <View style={{ paddingHorizontal: 16, paddingTop: 48, paddingBottom: 8 }}>
                <ProductGallery
                  images={selectedImages}
                  onImagePress={(index) => openLightbox(selectedImages, index)}
                />
              </View>

              <View style={{ paddingHorizontal: 20, paddingBottom: 8 }}>
                {/* Nome e categoria */}
                <Text style={[styles.modalTitle, { marginBottom: 2 }]}>
                  {selectedProduct ? (translatedFields[selectedProduct.id]?.name || selectedProduct.name) : ''}
                </Text>
                <Text style={styles.productCategory}>
                  {selectedProduct ? (translatedFields[selectedProduct.id]?.category || selectedProduct.category || 'Gerais') : 'Gerais'}
                </Text>

                {/* Vendedor */}
                {getSellerName(selectedProduct) && (
                  <View style={styles.sellerRow}>
                    <Feather name="user" size={13} color={Colors.primary} />
                    <Text style={styles.sellerRowText}>{getSellerName(selectedProduct)}</Text>
                  </View>
                )}

                {/* Descrição */}
                {!!selectedProduct?.description && (
                  <Text style={styles.detailDescription}>
                    {translatedFields[selectedProduct.id]?.description || selectedProduct.description}
                  </Text>
                )}

                {/* Preços */}
                <View style={styles.priceRow}>
                  <View style={styles.priceBox}>
                    <Text style={styles.priceBoxValue}>
                      {selectedProduct ? formatLocalizedPrice(selectedProduct.price, viewerLanguage) : 'R$ 0,00'}
                    </Text>
                    {!isPortuguese && selectedProduct && (
                      <Text style={{ fontSize: 12, color: Colors.light.textMuted, marginTop: 2 }}>
                        Valor original: {formatLocalizedPrice(selectedProduct.price, 'pt-BR')}
                      </Text>
                    )}
                    <Text style={styles.priceBoxLabel}>Preço do Produto</Text>
                  </View>
                </View>

                {/* Ações */}
                <View style={{ gap: 10, marginTop: 4 }}>
                  {user?.id !== selectedProduct?.userId ? (
                    <>
                      <TouchableOpacity
                        style={styles.modalBtnSubmit}
                        onPress={() => { setProductModal(false); setReserveModal(true); }}
                      >
                        <Feather name="shopping-cart" size={18} color="#fff" style={{ marginRight: 8 }} />
                        <Text style={styles.modalBtnSubmitText}>Reservar Produto</Text>
                      </TouchableOpacity>

                      <View style={{ flexDirection: 'row', gap: 10 }}>
                        <TouchableOpacity
                          style={[styles.modalBtnCancel, { flex: 1, borderColor: Colors.secondary, backgroundColor: Colors.secondary + '10' }]}
                          onPress={() => { setProductModal(false); setReviewModal(true); }}
                        >
                          <Text style={[styles.modalBtnText, { color: Colors.secondaryDark }]}>Avaliar</Text>
                        </TouchableOpacity>
                        <TouchableOpacity
                          style={[styles.modalBtnCancel, { flex: 1, borderColor: Colors.error, backgroundColor: Colors.error + '10' }]}
                          onPress={() => { setProductModal(false); setReportModal(true); }}
                        >
                          <Text style={[styles.modalBtnText, { color: Colors.error }]}>Denunciar</Text>
                        </TouchableOpacity>
                      </View>
                    </>
                  ) : (
                    <>
                      <View style={{ backgroundColor: Colors.info + '20', padding: 12, borderRadius: 8, alignItems: 'center' }}>
                        <Text style={{ color: Colors.info, fontWeight: 'bold' }}>Seu anúncio</Text>
                        <Text style={{ color: Colors.info, fontSize: 12, textAlign: 'center', marginTop: 4 }}>
                          Estoque: {selectedProduct?.stock ?? selectedProduct?.quantity ?? 1} unidades
                        </Text>
                      </View>
                      <TouchableOpacity
                        style={[styles.modalBtnCancel, { borderColor: Colors.error, backgroundColor: Colors.error + '10' }]}
                        onPress={() => {
                          setProductModal(false);
                          if (selectedProduct) handleDeleteProduct(selectedProduct.id, selectedProduct.name);
                        }}
                      >
                        <Feather name="trash-2" size={16} color={Colors.error} style={{ marginRight: 6 }} />
                        <Text style={[styles.modalBtnText, { color: Colors.error }]}>Excluir Anúncio</Text>
                      </TouchableOpacity>
                    </>
                  )}
                </View>
              </View>
            </ScrollView>
          </View>
        </View>
      </Modal>

      {/* Reserve */}
      <Modal visible={reserveModal} transparent animationType="fade">
        <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : 'height'} style={styles.modalOverlay}>
          <View style={styles.modalContent}>
            <Text style={styles.modalTitle}>Concretizar Reserva</Text>
            <Text style={{ marginBottom: 16, color: Colors.light.textSecondary, textAlign: 'center', fontSize: 13 }}>
              A reserva utilizará o saldo de sua carteira (Moeda Local ou USDC) para confirmação imediata.
            </Text>
            <TextInput style={styles.inputModal} placeholder="Data (DD/MM/AAAA) *" placeholderTextColor={Colors.light.textMuted} value={resDate} onChangeText={setResDate} />
            <TextInput style={styles.inputModal} placeholder="Horário (HH:MM) *" placeholderTextColor={Colors.light.textMuted} value={resTime} onChangeText={setResTime} />
            <TextInput style={styles.inputModal} placeholder="Observações para o Vendedor" placeholderTextColor={Colors.light.textMuted} value={resObs} onChangeText={setResObs} multiline />
            <View style={styles.modalActions}>
              <TouchableOpacity style={styles.modalBtnCancel} onPress={() => setReserveModal(false)} disabled={actionLoading}>
                <Text style={styles.modalBtnText}>Cancelar</Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.modalBtnSubmit} onPress={handleReserve} disabled={actionLoading}>
                {actionLoading ? <ActivityIndicator color="#fff" /> : <Text style={styles.modalBtnSubmitText}>Confirmar e Pagar</Text>}
              </TouchableOpacity>
            </View>
          </View>
        </KeyboardAvoidingView>
      </Modal>

      {/* Review */}
      <Modal visible={reviewModal} transparent animationType="fade">
        <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : 'height'} style={styles.modalOverlay}>
          <View style={styles.modalContent}>
            <Text style={styles.modalTitle}>Avaliar Produto</Text>
            <Text style={{ marginBottom: 16, color: Colors.light.textSecondary, textAlign: 'center', fontSize: 13 }}>
              A trava de segurança requer que você tenha uma reserva "Concluída".
            </Text>
            <TextInput style={styles.inputModal} placeholder="Nota (1 a 5) *" placeholderTextColor={Colors.light.textMuted} value={reviewRating} onChangeText={setReviewRating} keyboardType="numeric" />
            <TextInput style={styles.inputModal} placeholder="Escreva seu comentário *" placeholderTextColor={Colors.light.textMuted} value={reviewComment} onChangeText={setReviewComment} multiline />
            <View style={styles.modalActions}>
              <TouchableOpacity style={styles.modalBtnCancel} onPress={() => setReviewModal(false)} disabled={actionLoading}>
                <Text style={styles.modalBtnText}>Cancelar</Text>
              </TouchableOpacity>
              <TouchableOpacity style={[styles.modalBtnSubmit, { backgroundColor: Colors.secondary }]} onPress={handleReview} disabled={actionLoading}>
                {actionLoading ? <ActivityIndicator color="#fff" /> : <Text style={styles.modalBtnSubmitText}>Publicar Opinião</Text>}
              </TouchableOpacity>
            </View>
          </View>
        </KeyboardAvoidingView>
      </Modal>

      {/* Report */}
      <Modal visible={reportModal} transparent animationType="fade">
        <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : 'height'} style={styles.modalOverlay}>
          <View style={styles.modalContent}>
            <View style={{ alignItems: 'center', marginBottom: 16 }}>
              <Feather name="alert-triangle" size={32} color={Colors.error} />
              <Text style={[styles.modalTitle, { color: Colors.error, marginTop: 8 }]}>Tribunal Automático</Text>
            </View>
            <Text style={{ marginBottom: 16, color: Colors.light.textSecondary, textAlign: 'center', fontSize: 13 }}>
              3 queixas consistentes suspenderão o produto e o vendedor da Vitrine imediatamente.
            </Text>
            <TextInput style={styles.inputModal} placeholder="Descreva o golpe, fraude ou ofensa *" placeholderTextColor={Colors.light.textMuted} value={reportDesc} onChangeText={setReportDesc} multiline />
            <View style={styles.modalActions}>
              <TouchableOpacity style={styles.modalBtnCancel} onPress={() => setReportModal(false)} disabled={actionLoading}>
                <Text style={styles.modalBtnText}>Cancelar</Text>
              </TouchableOpacity>
              <TouchableOpacity style={[styles.modalBtnSubmit, { backgroundColor: Colors.error }]} onPress={handleReport} disabled={actionLoading}>
                {actionLoading ? <ActivityIndicator color="#fff" /> : <Text style={styles.modalBtnSubmitText}>Enviar Alerta</Text>}
              </TouchableOpacity>
            </View>
          </View>
        </KeyboardAvoidingView>
      </Modal>

      {/* Create — 1 Item ou Vários Itens em Lote */}
      <Modal visible={createModal} animationType="slide" transparent>
        <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : 'height'} style={styles.modalOverlay}>
          <View style={[styles.modalContent, { maxHeight: '94%' }]}>
            <Text style={styles.modalTitle}>Adicionar ao MENU</Text>

            {/* Seletor: 1 Item vs Vários Itens */}
            <View style={{ flexDirection: 'row', gap: 8, marginBottom: 12 }}>
              <TouchableOpacity
                style={[
                  styles.modeBtn,
                  { paddingVertical: 8 },
                  createTab === 'single' && styles.modeBtnActive,
                ]}
                onPress={() => setCreateTab('single')}
                disabled={isCreating}
              >
                <Feather name="plus-circle" size={14} color={createTab === 'single' ? '#fff' : Colors.primary} />
                <Text style={[styles.modeBtnText, { fontSize: 12 }, createTab === 'single' && styles.modeBtnTextActive]}>
                  1 Item (com foto)
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[
                  styles.modeBtn,
                  { paddingVertical: 8, borderColor: '#D97706' },
                  createTab === 'bulk' && { backgroundColor: '#D97706', borderColor: '#D97706' },
                ]}
                onPress={() => setCreateTab('bulk')}
                disabled={isCreating}
              >
                <Feather name="layers" size={14} color={createTab === 'bulk' ? '#fff' : '#B45309'} />
                <Text style={[styles.modeBtnText, { fontSize: 12, color: createTab === 'bulk' ? '#fff' : '#B45309' }]}>
                  ⚡ Vários Itens
                </Text>
              </TouchableOpacity>
            </View>

            {createTab === 'single' ? (
              <>
                <ScrollView showsVerticalScrollIndicator={false}>
                  {/* Slot único de Foto do Produto */}
                  <Text style={styles.photoSlotsLabel}>Foto do Produto (1 imagem)</Text>
                  <View style={{ alignItems: 'center', marginBottom: 14 }}>
                    {newProdImage ? (
                      <View style={{ width: '100%', height: 180, borderRadius: 12, overflow: 'hidden', position: 'relative', borderWidth: 1, borderColor: Colors.light.border }}>
                        <Image source={{ uri: newProdImage }} style={{ width: '100%', height: '100%' }} resizeMode="cover" />
                        <TouchableOpacity
                          style={{
                            position: 'absolute',
                            top: 8,
                            right: 8,
                            backgroundColor: 'rgba(239, 68, 68, 0.85)',
                            width: 32,
                            height: 32,
                            borderRadius: 16,
                            justifyContent: 'center',
                            alignItems: 'center',
                          }}
                          onPress={handleRemoveImage}
                          hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                        >
                          <Feather name="trash-2" size={16} color="#fff" />
                        </TouchableOpacity>
                      </View>
                    ) : (
                      <TouchableOpacity
                        style={{
                          width: '100%',
                          height: 130,
                          borderRadius: 12,
                          borderWidth: 2,
                          borderColor: Colors.light.border,
                          borderStyle: 'dashed',
                          backgroundColor: Colors.light.surfaceLight,
                          justifyContent: 'center',
                          alignItems: 'center',
                          gap: 6,
                        }}
                        onPress={handlePickImage}
                        activeOpacity={0.7}
                      >
                        <View style={{ width: 44, height: 44, borderRadius: 22, backgroundColor: Colors.primary + '15', justifyContent: 'center', alignItems: 'center' }}>
                          <Feather name="camera" size={22} color={Colors.primary} />
                        </View>
                        <Text style={{ fontSize: 13, fontWeight: '700', color: Colors.primary }}>
                          Adicionar Foto do Produto
                        </Text>
                        <Text style={{ fontSize: 11, color: Colors.light.textMuted }}>
                          Toque para escolher da galeria
                        </Text>
                      </TouchableOpacity>
                    )}
                  </View>

                  <Text style={{ fontSize: 12, fontWeight: '700', color: Colors.light.text, marginBottom: 4 }}>
                    Nome do Produto * (Nome comercial — não será traduzido)
                  </Text>
                  <TextInput style={styles.inputModal} placeholder="ex: Pastel de Belém, Caipirinha..." placeholderTextColor={Colors.light.textMuted} value={newProdName} onChangeText={setNewProdName} />

                  <Text style={{ fontSize: 12, fontWeight: '700', color: Colors.light.text, marginBottom: 4 }}>
                    Grupo * (Será traduzido para o idioma do visitante)
                  </Text>
                  <TextInput style={styles.inputModal} placeholder="ex: Alimentação, Bebidas, Turismo, Serviços..." placeholderTextColor={Colors.light.textMuted} value={newProdCat} onChangeText={setNewProdCat} />

                  <Text style={{ fontSize: 12, fontWeight: '700', color: Colors.light.text, marginBottom: 4 }}>
                    Subgrupo * (Será traduzido para o idioma do visitante)
                  </Text>
                  <TextInput style={styles.inputModal} placeholder="ex: Lanches Rápidos, Bebidas Típicas..." placeholderTextColor={Colors.light.textMuted} value={newProdDesc} onChangeText={setNewProdDesc} />

                  <Text style={{ fontSize: 12, fontWeight: '700', color: Colors.light.text, marginBottom: 4 }}>
                    Valor * (Será formatado e traduzido para a moeda do visitante)
                  </Text>
                  <TextInput style={styles.inputModal} placeholder="ex: 25.00" placeholderTextColor={Colors.light.textMuted} keyboardType="numeric" value={newProdPrice} onChangeText={setNewProdPrice} />
                </ScrollView>
                <View style={styles.modalActions}>
                  <TouchableOpacity style={styles.modalBtnCancel} onPress={() => setCreateModal(false)}>
                    <Text style={styles.modalBtnText}>Cancelar</Text>
                  </TouchableOpacity>
                  <TouchableOpacity style={styles.modalBtnSubmit} onPress={handleCreateProduct} disabled={isCreating}>
                    {isCreating ? <ActivityIndicator color="#fff" /> : <Text style={styles.modalBtnSubmitText}>Publicar</Text>}
                  </TouchableOpacity>
                </View>
              </>
            ) : !planLimits.allowBulkImport ? (
              <View style={{ paddingVertical: 18, alignItems: 'center', gap: 10 }}>
                <View style={{ width: 54, height: 54, borderRadius: 27, backgroundColor: '#FEF3C7', justifyContent: 'center', alignItems: 'center' }}>
                  <Feather name="layers" size={26} color="#D97706" />
                </View>
                <Text style={{ fontSize: 16, fontWeight: '800', color: Colors.light.text, textAlign: 'center' }}>
                  Importação em Lote é do Plano BUSINESS
                </Text>
                <Text style={{ fontSize: 13, color: Colors.light.textSecondary, textAlign: 'center', lineHeight: 19 }}>
                  No plano PRO você pode cadastrar até 100 itens no MENU individualmente.{'\n'}
                  Para importar vários itens de uma vez e ter MENU ilimitado, faça upgrade para o plano BUSINESS (R$ 99,90/mês).
                </Text>
                <View style={{ flexDirection: 'row', gap: 10, width: '100%', marginTop: 8 }}>
                  <TouchableOpacity style={styles.modalBtnCancel} onPress={() => setCreateTab('single')}>
                    <Text style={styles.modalBtnText}>Voltar para 1 Item</Text>
                  </TouchableOpacity>
                  <TouchableOpacity style={[styles.modalBtnSubmit, { backgroundColor: '#D97706' }]} onPress={openPlansModal}>
                    <Text style={styles.modalBtnSubmitText}>Assinar BUSINESS</Text>
                  </TouchableOpacity>
                </View>
              </View>
            ) : (
              <>
                <ScrollView showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
                  {/* Categoria padrão com chips rápidos */}
                  <Text style={{ fontSize: 12, fontWeight: '700', color: Colors.light.text, marginBottom: 6 }}>
                    Grupo / Categoria padrão dos itens:
                  </Text>
                  <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginBottom: 8 }} contentContainerStyle={{ gap: 6 }}>
                    {['Entradas', 'Pratos Principais', 'Bebidas', 'Drinks', 'Sobremesas', 'Passeios', 'Hospedagem'].map((cat) => {
                      const active = bulkDefaultCat === cat;
                      return (
                        <TouchableOpacity
                          key={cat}
                          onPress={() => setBulkDefaultCat(cat)}
                          style={{
                            paddingHorizontal: 10,
                            paddingVertical: 6,
                            borderRadius: 14,
                            backgroundColor: active ? Colors.primary : Colors.light.surfaceLight,
                            borderWidth: 1,
                            borderColor: active ? Colors.primary : Colors.light.border,
                          }}
                        >
                          <Text style={{ fontSize: 11, fontWeight: '700', color: active ? '#fff' : Colors.light.textSecondary }}>
                            {cat}
                          </Text>
                        </TouchableOpacity>
                      );
                    })}
                  </ScrollView>
                  <TextInput
                    style={[styles.inputModal, { paddingVertical: 8, fontSize: 13 }]}
                    placeholder="Ou digite o grupo padrão (ex: Petiscos)"
                    placeholderTextColor={Colors.light.textMuted}
                    value={bulkDefaultCat}
                    onChangeText={setBulkDefaultCat}
                  />

                  {/* Botão Colar Lista de Cardápio (WhatsApp / Planilha) */}
                  <TouchableOpacity
                    style={{
                      flexDirection: 'row',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: 6,
                      backgroundColor: '#FEF3C7',
                      borderWidth: 1,
                      borderColor: '#F59E0B',
                      borderRadius: 10,
                      paddingVertical: 9,
                      marginBottom: 10,
                    }}
                    onPress={() => setBulkPasteVisible((v) => !v)}
                  >
                    <Feather name="clipboard" size={14} color="#B45309" />
                    <Text style={{ fontSize: 12, fontWeight: '800', color: '#B45309' }}>
                      {bulkPasteVisible ? 'Fechar importador de texto' : '📋 Colar lista do WhatsApp / Excel (Mais rápido!)'}
                    </Text>
                  </TouchableOpacity>

                  {bulkPasteVisible && (
                    <View style={{ backgroundColor: Colors.light.surfaceLight, borderRadius: 10, padding: 10, borderWidth: 1, borderColor: '#F59E0B', marginBottom: 12 }}>
                      <Text style={{ fontSize: 11, color: Colors.light.textSecondary, marginBottom: 6 }}>
                        Cole 1 item por linha (ex: <Text style={{ fontWeight: '700' }}>Caipirinha - 28,00</Text> ou <Text style={{ fontWeight: '700' }}>Moqueca | 89.90 | Pratos | Para 2</Text>):
                      </Text>
                      <TextInput
                        style={[styles.inputModal, { minHeight: 90, textAlignVertical: 'top', fontSize: 13, backgroundColor: '#fff' }]}
                        multiline
                        placeholder={'Caipirinha de Limão - 28,00\nMoqueca Baiana | 89,90 | Pratos Principais\nÁgua Mineral 500ml - 8,00'}
                        placeholderTextColor={Colors.light.textMuted}
                        value={bulkPasteText}
                        onChangeText={setBulkPasteText}
                      />
                      <TouchableOpacity
                        style={{ backgroundColor: '#D97706', borderRadius: 8, paddingVertical: 10, alignItems: 'center' }}
                        onPress={handleParseBulkText}
                      >
                        <Text style={{ color: '#fff', fontWeight: '800', fontSize: 13 }}>Importar para a Lista</Text>
                      </TouchableOpacity>
                    </View>
                  )}

                  {/* Lista editável de itens */}
                  <View style={{ gap: 10 }}>
                    {bulkRows.map((row, idx) => (
                      <View
                        key={row.id}
                        style={{
                          backgroundColor: Colors.light.surfaceLight,
                          borderRadius: 10,
                          padding: 10,
                          borderWidth: 1,
                          borderColor: Colors.light.border,
                        }}
                      >
                        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                          <Text style={{ fontSize: 11, fontWeight: '800', color: Colors.primary }}>
                            Item #{idx + 1}
                          </Text>
                          <TouchableOpacity onPress={() => removeBulkRow(row.id)} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
                            <Feather name="trash-2" size={14} color={Colors.error} />
                          </TouchableOpacity>
                        </View>

                        <View style={{ flexDirection: 'row', gap: 8, marginBottom: 6 }}>
                          <TextInput
                            style={[styles.inputModal, { flex: 2, marginBottom: 0, paddingVertical: 8, fontSize: 13, backgroundColor: '#fff' }]}
                            placeholder="Nome do item *"
                            placeholderTextColor={Colors.light.textMuted}
                            value={row.name}
                            onChangeText={(v) => updateBulkRow(row.id, 'name', v)}
                          />
                          <TextInput
                            style={[styles.inputModal, { flex: 1, marginBottom: 0, paddingVertical: 8, fontSize: 13, backgroundColor: '#fff' }]}
                            placeholder="R$ 0,00 *"
                            placeholderTextColor={Colors.light.textMuted}
                            keyboardType="numeric"
                            value={row.price}
                            onChangeText={(v) => updateBulkRow(row.id, 'price', v)}
                          />
                        </View>

                        <View style={{ flexDirection: 'row', gap: 8 }}>
                          <TextInput
                            style={[styles.inputModal, { flex: 1, marginBottom: 0, paddingVertical: 6, fontSize: 12, backgroundColor: '#fff' }]}
                            placeholder={`Grupo (${bulkDefaultCat})`}
                            placeholderTextColor={Colors.light.textMuted}
                            value={row.category}
                            onChangeText={(v) => updateBulkRow(row.id, 'category', v)}
                          />
                          <TextInput
                            style={[styles.inputModal, { flex: 1.4, marginBottom: 0, paddingVertical: 6, fontSize: 12, backgroundColor: '#fff' }]}
                            placeholder="Descrição curta (opcional)"
                            placeholderTextColor={Colors.light.textMuted}
                            value={row.description}
                            onChangeText={(v) => updateBulkRow(row.id, 'description', v)}
                          />
                        </View>
                      </View>
                    ))}
                  </View>

                  <View style={{ flexDirection: 'row', gap: 8, marginTop: 10, marginBottom: 8 }}>
                    <TouchableOpacity
                      style={{ flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 5, paddingVertical: 9, borderRadius: 8, borderWidth: 1, borderColor: Colors.primary, backgroundColor: Colors.primary + '10' }}
                      onPress={() => addBulkRows(1)}
                    >
                      <Feather name="plus" size={14} color={Colors.primary} />
                      <Text style={{ fontSize: 12, fontWeight: '700', color: Colors.primary }}>+1 Linha</Text>
                    </TouchableOpacity>
                    <TouchableOpacity
                      style={{ flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 5, paddingVertical: 9, borderRadius: 8, borderWidth: 1, borderColor: Colors.primary, backgroundColor: Colors.primary + '10' }}
                      onPress={() => addBulkRows(5)}
                    >
                      <Feather name="plus-square" size={14} color={Colors.primary} />
                      <Text style={{ fontSize: 12, fontWeight: '700', color: Colors.primary }}>+5 Linhas</Text>
                    </TouchableOpacity>
                  </View>
                </ScrollView>

                <View style={styles.modalActions}>
                  <TouchableOpacity style={styles.modalBtnCancel} onPress={() => setCreateModal(false)} disabled={isCreating}>
                    <Text style={styles.modalBtnText}>Cancelar</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={[styles.modalBtnSubmit, { backgroundColor: '#D97706' }]}
                    onPress={handleCreateBulkProducts}
                    disabled={isCreating}
                  >
                    {isCreating ? (
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                        <ActivityIndicator color="#fff" size="small" />
                        <Text style={styles.modalBtnSubmitText}>
                          {bulkProgress ? `${bulkProgress.done}/${bulkProgress.total}` : 'Salvando...'}
                        </Text>
                      </View>
                    ) : (
                      <Text style={styles.modalBtnSubmitText}>
                        Publicar Tudo ({bulkRows.filter((r) => r.name.trim()).length})
                      </Text>
                    )}
                  </TouchableOpacity>
                </View>
              </>
            )}
          </View>
        </KeyboardAvoidingView>
      </Modal>

      {/* Lightbox */}
      <LightboxModal
        visible={lightboxVisible}
        images={lightboxImages}
        initialIndex={lightboxIndex}
        onClose={() => setLightboxVisible(false)}
      />

      {/* Coach Marks */}
      <CoachMark
        visible={coachVisible}
        onComplete={async () => { setCoachVisible(false); await markCoachDone('products'); }}
        steps={[
          {
            targetRef: modeToggleRef,
            title: 'Vitrine ou Meus Anúncios',
            description: 'Alterne entre o mercado público da comunidade e a lista de produtos que você mesmo anunciou.',
            tooltipPosition: 'bottom',
          },
          {
            targetRef: searchRef,
            title: 'Buscar na Vitrine',
            description: 'Busque produtos por nome, categoria ou pelo nome do vendedor.',
            tooltipPosition: 'bottom',
          },
          {
            targetRef: productListRef,
            title: 'Explorar Produtos',
            description: 'Toque em qualquer card para ver detalhes, galeria de fotos ampliadas, fazer reservas ou avaliar.',
            tooltipPosition: 'bottom',
          },
          {
            targetRef: fabRef,
            title: 'Publicar Anúncio',
            description: 'Vendedores PRO e BUSINESS podem criar novos anúncios tocando neste botão.',
            tooltipPosition: 'top',
          },
        ]}
      />

    </View>
  );
}

// ─── Export com Error Boundary ────────────────────────────────────────────────
export default function MarketplaceScreen() {
  return (
    <ScreenErrorBoundary>
      <MarketplaceScreenInner />
    </ScreenErrorBoundary>
  );
}

// ─── Estilos ──────────────────────────────────────────────────────────────────
const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: Colors.light.background,
  },

  // Toggle de modo
  modeToggleRow: {
    flexDirection: 'row',
    margin: Spacing.md,
    marginBottom: 0,
    gap: 8,
  },
  modeBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 10,
    paddingHorizontal: 12,
    borderRadius: BorderRadius.full,
    borderWidth: 1.5,
    borderColor: Colors.primary,
    backgroundColor: 'transparent',
  },
  modeBtnActive: {
    backgroundColor: Colors.primary,
    borderColor: Colors.primary,
  },
  modeBtnText: {
    color: Colors.primary,
    fontWeight: '700',
    fontSize: FontSize.sm,
  },
  modeBtnTextActive: {
    color: '#fff',
  },

  // Busca
  searchContainer: { padding: Spacing.md, paddingBottom: 0, marginTop: Spacing.sm },
  searchInputWrapper: {
    flexDirection: 'row', alignItems: 'center',
    backgroundColor: Colors.light.surface,
    borderRadius: BorderRadius.full,
    borderWidth: 1, borderColor: Colors.light.border,
    paddingHorizontal: Spacing.md,
  },
  searchIcon: { marginRight: Spacing.sm },
  searchInput: {
    flex: 1, paddingVertical: Spacing.md,
    color: Colors.light.text, fontSize: FontSize.md,
  },

  // Lista
  listContent: { padding: Spacing.md, gap: Spacing.sm, paddingBottom: 100 },
  productCard: {
    flexDirection: 'row',
    backgroundColor: Colors.light.surface,
    borderRadius: BorderRadius.md,
    padding: Spacing.md,
    gap: Spacing.md,
    borderWidth: 1, borderColor: Colors.light.border,
    alignItems: 'center',
  },
  productThumb: {
    backgroundColor: Colors.light.surfaceLight,
    justifyContent: 'center', alignItems: 'center',
  },
  imageBadge: {
    position: 'absolute',
    bottom: 4, right: 4,
    backgroundColor: 'rgba(0,0,0,0.6)',
    borderRadius: 8,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 4,
    paddingVertical: 2,
    gap: 2,
  },
  imageBadgeText: {
    color: '#fff',
    fontSize: 9,
    fontWeight: '700',
  },
  productInfo: { flex: 1, gap: 2 },
  productName: { color: Colors.light.text, fontSize: FontSize.md, fontWeight: '700' },
  productCategory: { color: Colors.secondary, fontSize: FontSize.xs, fontWeight: '600' },
  productDescription: { color: Colors.light.textSecondary, fontSize: FontSize.sm },
  productFooter: { flexDirection: 'row', justifyContent: 'space-between', marginTop: 4, alignItems: 'center' },
  productPrice: { color: Colors.success, fontSize: FontSize.md, fontWeight: '700' },
  productStock: { color: Colors.light.textMuted, fontSize: FontSize.sm },
  deleteBtn: { padding: 6 },

  // Badge do vendedor no card
  sellerBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    backgroundColor: Colors.primary + '12',
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 4,
    maxWidth: 120,
  },
  sellerBadgeText: {
    color: Colors.primary,
    fontSize: 10,
    fontWeight: '600',
    flexShrink: 1,
  },

  // Empty
  emptyContainer: { alignItems: 'center', padding: Spacing.xxl, gap: Spacing.sm },
  emptyTitle: { color: Colors.light.text, fontSize: FontSize.lg, fontWeight: '700' },
  emptySubtitle: { color: Colors.light.textSecondary, fontSize: FontSize.sm, textAlign: 'center' },

  // Error Boundary
  errorContainer: {
    flex: 1,
    justifyContent: 'center', alignItems: 'center',
    backgroundColor: Colors.light.background,
    padding: 24,
  },
  errorTitle: {
    color: Colors.light.text, fontSize: 18, fontWeight: '700', marginTop: 16, textAlign: 'center',
  },
  errorMsg: {
    color: Colors.light.textMuted, fontSize: 13, marginTop: 8, textAlign: 'center',
  },

  // Modais base
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.6)',
    justifyContent: 'center', alignItems: 'center',
  },
  modalContent: {
    width: '92%',
    backgroundColor: Colors.light.surface,
    borderRadius: BorderRadius.lg,
    padding: Spacing.lg,
    borderWidth: 1, borderColor: Colors.light.border,
  },
  modalTitle: {
    color: Colors.light.text, fontSize: FontSize.lg,
    fontWeight: '700', textAlign: 'center', marginBottom: Spacing.md,
  },
  inputModal: {
    backgroundColor: Colors.light.surfaceLight,
    borderRadius: BorderRadius.sm,
    padding: Spacing.md,
    color: Colors.light.text,
    fontSize: FontSize.md,
    borderWidth: 1, borderColor: Colors.light.border,
    marginBottom: Spacing.sm,
  },
  modalActions: { flexDirection: 'row', gap: Spacing.md, marginTop: Spacing.sm },
  modalBtnCancel: {
    flex: 1, padding: Spacing.md, borderRadius: BorderRadius.sm,
    alignItems: 'center', justifyContent: 'center',
    backgroundColor: Colors.light.surfaceLight,
    borderWidth: 1, borderColor: Colors.light.border,
    flexDirection: 'row',
  },
  modalBtnText: { color: Colors.light.textSecondary, fontWeight: '600' },
  modalBtnSubmit: {
    flex: 1, padding: Spacing.md, borderRadius: BorderRadius.sm,
    alignItems: 'center', justifyContent: 'center',
    backgroundColor: Colors.primary,
    flexDirection: 'row',
  },
  modalBtnSubmitText: { color: '#fff', fontWeight: '700' },

  // FAB
  fab: {
    position: 'absolute', bottom: 20, right: 20,
    backgroundColor: Colors.primary,
    width: 56, height: 56, borderRadius: 28,
    justifyContent: 'center', alignItems: 'center',
    elevation: 4,
    shadowColor: '#000', shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.3, shadowRadius: 4,
  },

  // Detail modal
  detailCloseBtn: {
    position: 'absolute', right: 12, top: 12, zIndex: 10,
  },
  detailCloseBtnInner: {
    backgroundColor: Colors.light.surfaceLight,
    borderRadius: 20,
    padding: 6,
    borderWidth: 1,
    borderColor: Colors.light.border,
  },
  sellerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    marginTop: 6,
    marginBottom: 4,
  },
  sellerRowText: {
    color: Colors.primary,
    fontSize: FontSize.sm,
    fontWeight: '600',
  },
  detailDescription: {
    color: Colors.light.textSecondary,
    fontSize: FontSize.sm,
    lineHeight: 20,
    marginTop: 8,
    marginBottom: 8,
  },
  priceRow: {
    flexDirection: 'row',
    gap: 12,
    marginVertical: 16,
  },
  priceBox: {
    flex: 1,
    alignItems: 'center',
    backgroundColor: Colors.success + '12',
    borderRadius: BorderRadius.sm,
    paddingVertical: 12,
  },
  priceBoxValue: {
    fontSize: FontSize.xl,
    fontWeight: '800',
    color: Colors.success,
  },
  priceBoxLabel: {
    fontSize: FontSize.xs,
    color: Colors.light.textMuted,
    marginTop: 2,
  },

  // Galeria de detalhes
  galleryEmpty: {
    height: 120,
    backgroundColor: Colors.light.surfaceLight,
    borderRadius: BorderRadius.sm,
    justifyContent: 'center',
    alignItems: 'center',
    marginBottom: 12,
  },
  gallerySingle: {
    width: '100%',
    height: 200,
    borderRadius: BorderRadius.sm,
    overflow: 'hidden',
    marginBottom: 12,
  },
  galleryTapHint: {
    position: 'absolute',
    bottom: 8,
    right: 8,
    backgroundColor: 'rgba(0,0,0,0.55)',
    borderRadius: 6,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 8,
    paddingVertical: 4,
    gap: 4,
  },
  galleryTapHintText: {
    color: '#fff',
    fontSize: 11,
    fontWeight: '600',
  },
  galleryScroll: {
    marginBottom: 4,
  },
  galleryItem: {
    width: 150,
    height: 150,
    borderRadius: BorderRadius.sm,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: Colors.light.border,
  },
  galleryIndexBadge: {
    position: 'absolute',
    bottom: 6,
    right: 6,
    backgroundColor: 'rgba(0,0,0,0.5)',
    borderRadius: 6,
    padding: 4,
  },
  galleryHint: {
    color: Colors.light.textMuted,
    fontSize: 11,
    textAlign: 'center',
    marginBottom: 8,
  },

  // Lightbox
  lightboxOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.97)',
    justifyContent: 'center',
    alignItems: 'center',
  },
  lightboxClose: {
    position: 'absolute',
    top: 52,
    right: 20,
    zIndex: 20,
  },
  lightboxCloseBtn: {
    backgroundColor: 'rgba(255,255,255,0.15)',
    borderRadius: 20,
    padding: 8,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.25)',
  },
  lightboxCounter: {
    position: 'absolute',
    top: 56,
    left: 0,
    right: 0,
    alignItems: 'center',
    zIndex: 10,
  },
  lightboxCounterText: {
    color: 'rgba(255,255,255,0.8)',
    fontSize: 14,
    fontWeight: '600',
    backgroundColor: 'rgba(0,0,0,0.4)',
    paddingHorizontal: 14,
    paddingVertical: 4,
    borderRadius: 12,
  },
  lightboxNav: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    width: '100%',
    paddingHorizontal: 16,
    marginTop: 24,
  },
  lightboxNavBtn: {
    backgroundColor: 'rgba(255,255,255,0.15)',
    borderRadius: 24,
    padding: 10,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.2)',
  },
  lightboxNavBtnDisabled: {
    opacity: 0.3,
  },
  lightboxDots: {
    flexDirection: 'row',
    gap: 8,
    alignItems: 'center',
  },
  dot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: 'rgba(255,255,255,0.35)',
  },
  dotActive: {
    backgroundColor: '#fff',
    width: 20,
    borderRadius: 4,
  },

  // Create — slots de foto
  photoSlotsLabel: {
    color: Colors.light.textSecondary,
    fontSize: FontSize.sm,
    fontWeight: '600',
    marginBottom: 8,
  },
  photoSlotsRow: {
    flexDirection: 'row',
    gap: 10,
    marginBottom: 16,
  },
  photoSlotWrapper: {
    flex: 1,
    aspectRatio: 1,
  },
  photoSlot: {
    flex: 1,
    borderRadius: 8,
    overflow: 'hidden',
  },
  photoSlotRemove: {
    position: 'absolute',
    top: 4,
    right: 4,
    backgroundColor: 'rgba(0,0,0,0.6)',
    borderRadius: 10,
    padding: 3,
  },
  photoSlotEmpty: {
    flex: 1,
    borderRadius: 8,
    backgroundColor: Colors.light.surfaceLight,
    borderWidth: 1.5,
    borderColor: Colors.light.border,
    borderStyle: 'dashed',
    justifyContent: 'center',
    alignItems: 'center',
    gap: 4,
    aspectRatio: 1,
  },
  photoSlotEmptyText: {
    color: Colors.light.textMuted,
    fontSize: 11,
    fontWeight: '500',
  },

  // Banner de filtro por vendedor
  sellerFilterBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: Colors.primary + '12',
    borderBottomWidth: 1,
    borderBottomColor: Colors.primary + '25',
    paddingHorizontal: Spacing.md,
    paddingVertical: 10,
  },
  sellerFilterText: {
    flex: 1,
    color: Colors.primary,
    fontSize: FontSize.sm,
  },
});
