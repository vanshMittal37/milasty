import React, { useState, useEffect } from 'react';
import { useParams, useNavigate, Link, useSearchParams, useLocation } from 'react-router-dom';
import {
  ArrowLeft, Save, Upload, Trash2, RefreshCw, Image as ImageIcon, Plus,
  Check, X, FileText, AlertCircle, Calendar, Sparkles, CheckSquare, Square,
  ArrowUp, ArrowDown, Star, GripVertical, Globe, Search, Copy, ExternalLink, HelpCircle
} from 'lucide-react';
import api from '../../api/axios';
import { useToast } from '../../context/ToastContext';
import { useCategories } from '../../context/CategoryContext';

export const PREDEFINED_NUTRITION_LIST = [
  { key: 'energy', label: 'Calories / Energy', unit: 'kcal/100g' },
  { key: 'protein', label: 'Protein', unit: 'g' },
  { key: 'total_fat', label: 'Total Fat', unit: 'g' },
  { key: 'saturated_fat', label: 'Saturated Fat', unit: 'g' },
  { key: 'trans_fat', label: 'Trans Fat', unit: 'g' },
  { key: 'carbohydrates', label: 'Carbohydrates', unit: 'g' },
  { key: 'dietary_fiber', label: 'Dietary Fiber', unit: 'g' },
  { key: 'total_sugars', label: 'Total Sugars', unit: 'g' },
  { key: 'added_sugars', label: 'Added Sugars', unit: 'g' },
  { key: 'sodium', label: 'Sodium', unit: 'mg' },
  { key: 'calcium', label: 'Calcium', unit: 'mg' },
  { key: 'iron', label: 'Iron', unit: 'mg' },
  { key: 'potassium', label: 'Potassium', unit: 'mg' },
  { key: 'cholesterol', label: 'Cholesterol', unit: 'mg' },
  { key: 'vitamin_d', label: 'Vitamin D', unit: 'mcg' },
  { key: 'vitamin_b12', label: 'Vitamin B12', unit: 'mcg' },
];

export const PRESET_BADGES = [
  'High Fiber',
  'Gluten-Free',
  'Calcium+',
  'Organic',
  'No Palm Oil',
  'No Maida',
  'New',
  'Top Rated',
];

export default function AdminProductForm() {
  const { id } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const isEdit = !!id;
  const isPrebookQuery = searchParams.get('prebook') === 'true' || location.pathname.includes('/prebookings');
  const { toast } = useToast();
  const { categories: ctxCategories, refreshCategories } = useCategories();

  const emptyForm = {
    title: '',
    slug: '',
    subtitle: '',
    description: '',
    category: 'cookies',
    category_id: '',
    price: '',
    originalPrice: '',
    discountType: 'none',
    discountValue: '',
    shippingWeight: '',
    isAvailable: true,
    pieces: '',
    netWeight: '',
    sku: '',
    status: 'active',
    isFeatured: true,
    isBestseller: false,
    delivery_option_id: '',
    image: '',
    secondaryImage: '',
    labReportUrl: '',
    labReports: [], // [{ title, url }] — every lab report for this product
    allergens: '',
    targetAudience: '',
    variants: [],
    allow_customization: false,
    customization_placeholder: '',
    meta_title: '',
    meta_description: '',
    focus_keyword: '',
    seo_slug: '',
  };

  const [formData, setFormData] = useState(emptyForm);
  const [categories, setCategories] = useState([]);
  const [loading, setLoading] = useState(false);
  const [uploadingMain, setUploadingMain] = useState(false);
  const [uploadingSec, setUploadingSec] = useState(false);
  const [uploadingReport, setUploadingReport] = useState(false);
  const [loadingDetails, setLoadingDetails] = useState(false);

  // Structured Lists State
  const [badgesList, setBadgesList] = useState([]);
  const [customBadgeInput, setCustomBadgeInput] = useState('');

  const [ingredientsList, setIngredientsList] = useState([]);
  const [newIngredientInput, setNewIngredientInput] = useState('');
  const [bulkIngredientsInput, setBulkIngredientsInput] = useState('');
  const [draggedIngredientIdx, setDraggedIngredientIdx] = useState(null);
  const [dropTargetIngredientIdx, setDropTargetIngredientIdx] = useState(null);

  const [benefitsList, setBenefitsList] = useState([]);
  const [newBenefitInput, setNewBenefitInput] = useState('');

  // Structured Nutrition State: { [key]: { label, value, unit } }
  const [nutritionMap, setNutritionMap] = useState({});
  const [customNutritionLabel, setCustomNutritionLabel] = useState('');
  const [customNutritionValue, setCustomNutritionValue] = useState('');
  const [customNutritionUnit, setCustomNutritionUnit] = useState('g');
  const [draggedNutritionKey, setDraggedNutritionKey] = useState(null);
  const [dropTargetNutritionKey, setDropTargetNutritionKey] = useState(null);

  // Product-Level SEO State
  const [secondaryKeywordsList, setSecondaryKeywordsList] = useState([]);
  const [newSecondaryKeywordInput, setNewSecondaryKeywordInput] = useState('');
  const [bulkSecondaryKeywordsInput, setBulkSecondaryKeywordsInput] = useState('');
  const [originalProductSlug, setOriginalProductSlug] = useState('');

  // Pack Weight Variants Drag & Drop State
  const [draggedVariantIdx, setDraggedVariantIdx] = useState(null);
  const [dropTargetVariantIdx, setDropTargetVariantIdx] = useState(null);

  // Multi-Image Gallery State
  const [galleryImages, setGalleryImages] = useState([]);
  const [uploadingGallery, setUploadingGallery] = useState(false);
  const [uploadProgressText, setUploadProgressText] = useState('');
  const [draggedImgIdx, setDraggedImgIdx] = useState(null);

  // Dynamic Product Delivery Availability Options State
  const [deliveryOptions, setDeliveryOptions] = useState([]);
  const [deliveryOptionsLoading, setDeliveryOptionsLoading] = useState(false);
  const [showAddDeliveryOption, setShowAddDeliveryOption] = useState(false);
  const [newDeliveryOptionName, setNewDeliveryOptionName] = useState('');
  const [savingDeliveryOption, setSavingDeliveryOption] = useState(false);
  const [deliveryOptionError, setDeliveryOptionError] = useState('');

  // Pre-Booking Config State
  const [prebookingEnabled, setPrebookingEnabled] = useState(false);
  const [preorderAllowed, setPreorderAllowed] = useState(true);
  const [prebookingLaunchDate, setPrebookingLaunchDate] = useState('');
  const [prebookingDisplayOrder, setPrebookingDisplayOrder] = useState(1);
  const [existingPrebookingId, setExistingPrebookingId] = useState(null);

  const handleMultiFileUpload = async (e) => {
    const files = Array.from(e.target.files || []);
    if (files.length === 0) return;

    for (const f of files) {
      if (!f.type.match(/^image\/(jpeg|jpg|png|webp)$/i)) {
        toast.error(`File "${f.name}" is not a supported image format (JPG, PNG, WEBP).`);
        return;
      }
      if (f.size > 15 * 1024 * 1024) {
        toast.error(`File "${f.name}" exceeds 15MB size limit.`);
        return;
      }
    }

    setUploadingGallery(true);
    let updatedList = [...galleryImages];
    let failedCount = 0;

    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      setUploadProgressText(`Uploading ${i + 1}/${files.length}...`);
      try {
        const base64Data = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.readAsDataURL(file);
          reader.onload = () => resolve(reader.result);
          reader.onerror = reject;
        });

        const res = await api.post('/upload', { image: base64Data });
        if (res.data && res.data.url) {
          const isFirst = updatedList.length === 0;
          updatedList.push({
            id: `img-${Date.now()}-${i}`,
            image_url: res.data.url,
            public_id: res.data.public_id || '',
            sort_order: updatedList.length,
            is_primary: isFirst,
            alt_text: '',
          });
        } else {
          failedCount++;
        }
      } catch (err) {
        console.error('Multi image upload error:', err);
        failedCount++;
      }
    }

    if (updatedList.length > 0 && !updatedList.some(img => img.is_primary)) {
      updatedList[0].is_primary = true;
    }

    setGalleryImages(updatedList);
    const primaryObj = updatedList.find(img => img.is_primary) || updatedList[0];
    const secObj = updatedList.length > 1 ? updatedList[1] : primaryObj;
    setFormData(prev => ({
      ...prev,
      image: primaryObj ? primaryObj.image_url : '',
      secondaryImage: secObj ? secObj.image_url : '',
    }));

    setUploadingGallery(false);
    setUploadProgressText('');
    if (failedCount > 0) {
      toast.error(`${failedCount} image(s) failed to upload.`);
    } else {
      toast.success(`${files.length} image(s) uploaded successfully!`);
    }
  };

  const handleSetPrimaryImage = (index) => {
    const updated = galleryImages.map((img, idx) => ({
      ...img,
      is_primary: idx === index,
      sort_order: idx,
    }));
    setGalleryImages(updated);
    const primaryObj = updated[index];
    const secObj = updated.length > 1 ? (index === 0 ? updated[1] : updated[0]) : primaryObj;
    setFormData(prev => ({
      ...prev,
      image: primaryObj ? primaryObj.image_url : '',
      secondaryImage: secObj ? secObj.image_url : '',
    }));
    toast.success('Set as primary product image');
  };

  const handleMoveImage = (index, direction) => {
    const targetIdx = index + direction;
    if (targetIdx < 0 || targetIdx >= galleryImages.length) return;
    const updated = [...galleryImages];
    const temp = updated[index];
    updated[index] = updated[targetIdx];
    updated[targetIdx] = temp;

    const reordered = updated.map((img, idx) => ({ ...img, sort_order: idx }));
    setGalleryImages(reordered);
    const primaryObj = reordered.find(img => img.is_primary) || reordered[0];
    setFormData(prev => ({
      ...prev,
      image: primaryObj ? primaryObj.image_url : '',
    }));
  };

  const handleRemoveGalleryImage = (index) => {
    const target = galleryImages[index];
    const filtered = galleryImages.filter((_, idx) => idx !== index);
    if (target?.is_primary && filtered.length > 0) {
      filtered[0].is_primary = true;
    }
    const reordered = filtered.map((img, idx) => ({ ...img, sort_order: idx }));
    setGalleryImages(reordered);

    const primaryObj = reordered.find(img => img.is_primary) || reordered[0];
    const secObj = reordered.length > 1 ? reordered[1] : primaryObj;
    setFormData(prev => ({
      ...prev,
      image: primaryObj ? primaryObj.image_url : '',
      secondaryImage: secObj ? secObj.image_url : '',
    }));
    toast.info('Image removed from gallery');
  };

  const fetchDeliveryOptions = async () => {
    setDeliveryOptionsLoading(true);
    try {
      const res = await api.get('/delivery-options');
      const opts = Array.isArray(res.data?.options) ? res.data.options : [];
      setDeliveryOptions(opts);
      setFormData((prev) => {
        if (prev.delivery_option_id) return prev;
        const defaultOpt =
          opts.find((o) => String(o.name || '').trim().toLowerCase() === 'all india delivery available') ||
          opts[0];
        if (defaultOpt?.id && !defaultOpt.isDefaultFallback) {
          return { ...prev, delivery_option_id: defaultOpt.id };
        }
        return prev;
      });
    } catch (err) {
      console.error('Error loading delivery options:', err);
    } finally {
      setDeliveryOptionsLoading(false);
    }
  };

  const handleSaveNewDeliveryOption = async () => {
    const clean = newDeliveryOptionName.trim();
    if (!clean) {
      setDeliveryOptionError('Please enter a delivery option name.');
      return;
    }
    const localDup = deliveryOptions.find(
      (o) => String(o.name || '').trim().toLowerCase() === clean.toLowerCase()
    );
    if (localDup) {
      setDeliveryOptionError(`"${localDup.name}" already exists.`);
      return;
    }
    setSavingDeliveryOption(true);
    setDeliveryOptionError('');
    try {
      const res = await api.post('/delivery-options', { name: clean });
      const created = res.data?.option;
      if (created?.id) {
        const refreshed = await api.get('/delivery-options');
        const nextOpts = Array.isArray(refreshed.data?.options) ? refreshed.data.options : [...deliveryOptions, created];
        setDeliveryOptions(nextOpts);
        setFormData((prev) => ({ ...prev, delivery_option_id: created.id }));
        setNewDeliveryOptionName('');
        setShowAddDeliveryOption(false);
        toast.success(`Added delivery option: ${created.name}`);
      }
    } catch (err) {
      const msg = err.response?.data?.message || 'Could not save delivery option.';
      setDeliveryOptionError(msg);
      toast.error(msg);
    } finally {
      setSavingDeliveryOption(false);
    }
  };

  useEffect(() => {
    fetchDeliveryOptions();
  }, []);

  useEffect(() => {
    if (ctxCategories && ctxCategories.length > 0) {
      setCategories(ctxCategories);
      // Auto-set category_id if form doesn't have one yet
      setFormData(prev => {
        if (!prev.category_id) {
          // Find matching category by current category slug
          const matchedCat = ctxCategories.find(c =>
            c.slug === prev.category || c.id === prev.category_id
          ) || ctxCategories[0];
          if (matchedCat) {
            return { ...prev, category_id: matchedCat.id || matchedCat._id || '', category: matchedCat.slug || prev.category };
          }
        }
        return prev;
      });
    } else {
      fetchCategories();
    }
  }, [ctxCategories]);

  useEffect(() => {
    if (isEdit) {
      fetchProductDetails();
    } else {
      setFormData(emptyForm);
      setBadgesList(['High Fiber']);
      setIngredientsList(['Millet Flour', 'Desi Ghee', 'Jaggery']);
      setBenefitsList(['Rich in Fiber', 'No Refined Sugar']);
      setSecondaryKeywordsList([]);
      setNewSecondaryKeywordInput('');
      setBulkSecondaryKeywordsInput('');
      setOriginalProductSlug('');
      const defaultNutr = {};
      PREDEFINED_NUTRITION_LIST.slice(0, 4).forEach((item) => {
        defaultNutr[item.key] = { label: item.label, value: '', unit: item.unit };
      });
      setNutritionMap(defaultNutr);

      if (isPrebookQuery) {
        setPrebookingEnabled(true);
        const defaultDate = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString().split('T')[0];
        setPrebookingLaunchDate(defaultDate);
      }
    }
  }, [id, isPrebookQuery]);

  const fetchCategories = async () => {
    try {
      const res = await api.get('/categories');
      if (res.data) setCategories(res.data);
    } catch (e) {
      setCategories(ctxCategories && ctxCategories.length > 0 ? ctxCategories : [
        { name: 'COOKIES', slug: 'cookies' },
        { name: 'DAILY BAKES', slug: 'daily' },
        { name: 'GIFTING HAMPER', slug: 'gifting' },
        { name: 'STARTER BOX', slug: 'starter' },
      ]);
    }
  };

  const fetchProductDetails = async () => {
    setLoadingDetails(true);
    try {
      const [prodRes, pbRes] = await Promise.all([
        api.get(`/products/${id}`),
        api.get('/prebookings/admin/all').catch(() => ({ data: [] })),
      ]);

      if (prodRes.data) {
        const p = prodRes.data;
        // Badges parsing
        const rawBadges = p.badges;
        const parsedB = Array.isArray(rawBadges)
          ? rawBadges
          : (typeof rawBadges === 'string' ? rawBadges.split(',').map((s) => s.trim()).filter(Boolean) : []);

        // Bestseller section membership = the product's flag only; badges load exactly as saved
        const isBs = p.isBestseller === true || p.is_bestseller === true;
        // The Bestseller badge no longer exists — the Bestseller dropdown alone controls the section
        setBadgesList([...new Set(parsedB)].filter((b) => !/best\s*seller/i.test(String(b))));

        setFormData({
          title: p.title || '',
          slug: p.slug || '',
          subtitle: p.subtitle || '',
          description: p.description || '',
          category: p.category || 'cookies',
          category_id: p.category_id || p.categoryId || '',
          price: p.basePrice || p.base_price || p.nutritionFacts?.base_price || p.price || '',
          originalPrice: p.originalPrice || p.original_price || (p.price && p.price < (p.basePrice || p.price) ? (p.basePrice || p.price) : ''),
          discountType: p.discountType || p.discount_type || p.nutritionFacts?.discount_type || 'none',
          discountValue: p.discountValue !== undefined ? p.discountValue : (p.discount_value !== undefined ? p.discount_value : (p.nutritionFacts?.discount_value || '')),
          isAvailable: p.isAvailable !== undefined
            ? Boolean(p.isAvailable)
            : (p.is_available !== undefined ? Boolean(p.is_available) : (p.inStock !== undefined ? Boolean(p.inStock) : true)),
          pieces: p.pieces || p.nutritionFacts?.pieces || '',
          netWeight: p.netWeight || p.net_weight || p.nutritionFacts?.net_weight || p.nutritionFacts?.netWeight || '',
          shippingWeight: p.shippingWeight !== undefined && p.shippingWeight !== null && p.shippingWeight !== '' ? p.shippingWeight : (p.shipping_weight !== undefined && p.shipping_weight !== null && p.shipping_weight !== '' ? p.shipping_weight : (p.nutritionFacts?.shipping_weight || p.nutritionFacts?.shippingWeight || '')),
          sku: p.sku || '',
          status: p.status || (p.is_active !== false ? 'active' : 'inactive'),
          isFeatured: p.isFeatured !== false,
          isBestseller: isBs,
          delivery_option_id: p.delivery_option_id || p.deliveryOptionId || p.deliveryOption?.id || '',
          image: p.image || p.image_url || '',
          secondaryImage: p.secondaryImage || p.secondary_image_url || '',
          labReportUrl: p.labReportUrl || p.lab_report_url || '',
          labReports: Array.isArray(p.labReports) && p.labReports.length > 0
            ? p.labReports.map((r) => ({ title: r.title || '', url: r.url || '' }))
            : ((p.labReportUrl || p.lab_report_url) ? [{ title: '', url: p.labReportUrl || p.lab_report_url }] : []),
          allergens: p.allergens || '',
          targetAudience: p.targetAudience || p.target_audience || '',
          allow_customization: Boolean(p.allow_customization || p.allowCustomization),
          customization_placeholder: p.customization_placeholder || p.customizationPlaceholder || '',
          meta_title: p.meta_title || p.metaTitle || '',
          meta_description: p.meta_description || p.metaDescription || '',
          focus_keyword: p.focus_keyword || p.focusKeyword || '',
          seo_slug: p.seo_slug || p.seoSlug || p.slug || '',
          variants: (p.variants || []).map((v) => ({
            id: v.id,
            name: v.name || '',
            weight: v.weight || '',
            originalPrice: v.originalPrice !== undefined && v.originalPrice !== null ? v.originalPrice : (v.original_price !== undefined && v.original_price !== null ? v.original_price : (v.price || '')),
            discountType: v.discountType || v.discount_type || 'none',
            discountValue: v.discountValue !== undefined && v.discountValue !== null ? v.discountValue : (v.discount_value !== undefined && v.discount_value !== null ? v.discount_value : ''),
            price: v.price !== undefined && v.price !== null ? v.price : '',
            isAvailable: v.isAvailable !== undefined
              ? Boolean(v.isAvailable)
              : (v.is_available !== undefined ? Boolean(v.is_available) : (v.in_stock !== undefined ? Boolean(v.in_stock) : true)),
            shippingWeight: v.shippingWeight !== undefined && v.shippingWeight !== null ? v.shippingWeight : (v.shipping_weight !== undefined && v.shipping_weight !== null ? v.shipping_weight : ''),
            sku: v.sku || '',
          })),
        });

        setOriginalProductSlug(p.slug || '');

        // Secondary keywords parsing
        const rawSec = p.secondary_keywords || p.secondaryKeywords || [];
        const parsedSec = Array.isArray(rawSec)
          ? rawSec.map((s) => String(s).trim()).filter(Boolean)
          : (typeof rawSec === 'string' ? rawSec.split(',').map((s) => s.trim()).filter(Boolean) : []);
        setSecondaryKeywordsList(parsedSec);

        // Ingredients parsing
        const rawIng = p.ingredients;
        const parsedI = Array.isArray(rawIng)
          ? rawIng
          : (typeof rawIng === 'string' ? rawIng.split(',').map((s) => s.trim()).filter(Boolean) : []);
        setIngredientsList(parsedI);

        // Benefits parsing
        const rawBen = p.benefits;
        const parsedBen = Array.isArray(rawBen)
          ? rawBen
          : (typeof rawBen === 'string' ? rawBen.split(',').map((s) => s.trim()).filter(Boolean) : []);
        setBenefitsList(parsedBen);

        // Nutrition Map parsing
        const rawNutr = p.nutritionFacts || p.nutrition_facts || {};
        const nMap = {};

        // Parse key-value entries in saved nutrition_order (postgres jsonb reorders keys).
        const INTERNAL_NUTRITION_KEYS = ['pieces', 'variant_stocks', 'variant_order', 'nutrition_order', 'availability', 'shipping_weight', 'shippingWeight', 'net_weight', 'base_price', 'discount_type', 'discount_value', '_seo', 'seo_metadata'];
        const rawEntries = Object.entries(rawNutr).filter(([k]) => !INTERNAL_NUTRITION_KEYS.includes(k));
        const savedOrder = Array.isArray(p.nutritionOrder)
          ? p.nutritionOrder
          : (Array.isArray(rawNutr.nutrition_order) ? rawNutr.nutrition_order : []);
        if (savedOrder.length > 0) {
          const orderIdx = new Map(savedOrder.map((k, i) => [k, i]));
          rawEntries.sort(([a], [b]) => {
            const ia = orderIdx.has(a) ? orderIdx.get(a) : Number.MAX_SAFE_INTEGER;
            const ib = orderIdx.has(b) ? orderIdx.get(b) : Number.MAX_SAFE_INTEGER;
            return ia - ib;
          });
        }
        rawEntries.forEach(([k, val]) => {
          if (val && typeof val === 'object' && val.value !== undefined) {
            nMap[k] = { label: val.label || k.replace(/_/g, ' '), value: val.value, unit: val.unit || 'g' };
          } else if (val !== undefined && val !== null && val !== '') {
            const predef = PREDEFINED_NUTRITION_LIST.find((item) => item.key === k);
            nMap[k] = {
              label: predef ? predef.label : k.replace(/_/g, ' '),
              value: val,
              unit: predef ? predef.unit : 'g',
            };
          }
        });
        setNutritionMap(nMap);

        // Load gallery images from product.images array so they show in the gallery editor
        if (Array.isArray(p.images) && p.images.length > 0) {
          const mapped = p.images.map((img, idx) => ({
            id: img.id || `img-${idx}`,
            image_url: img.image_url || img.url || img,
            public_id: img.public_id || '',
            sort_order: img.sort_order !== undefined ? img.sort_order : idx,
            is_primary: img.is_primary !== undefined ? img.is_primary : idx === 0,
            alt_text: img.alt_text || '',
          }));
          setGalleryImages(mapped);
        } else {
          // Fallback: seed gallery from image_url and secondary_image_url fields
          const seed = [];
          const primaryUrl = p.image || p.image_url || '';
          const secondaryUrl = p.secondaryImage || p.secondary_image_url || '';
          if (primaryUrl) seed.push({ id: 'img-primary', image_url: primaryUrl, public_id: '', sort_order: 0, is_primary: true, alt_text: '' });
          if (secondaryUrl && secondaryUrl !== primaryUrl) seed.push({ id: 'img-secondary', image_url: secondaryUrl, public_id: '', sort_order: 1, is_primary: false, alt_text: '' });
          setGalleryImages(seed);
        }

        // Check if attached to pre-booking
        const pbList = Array.isArray(pbRes.data) ? pbRes.data : (pbRes.data?.prebookings || []);
        const matchedPb = pbList.find((pb) => String(pb.productId || pb.product_id) === String(p.id || id));
        if (matchedPb) {
          setExistingPrebookingId(matchedPb.id);
          setPrebookingEnabled(matchedPb.enabled !== false);
          setPreorderAllowed(matchedPb.preorderEnabled !== false);
          const dateStr = matchedPb.launchDate || matchedPb.launch_date;
          if (dateStr) {
            setPrebookingLaunchDate(new Date(dateStr).toISOString().split('T')[0]);
          }
          setPrebookingDisplayOrder(matchedPb.displayOrder || 1);
        }
      }
    } catch (e) {
      toast.error('Failed to load product details');
    } finally {
      setLoadingDetails(false);
    }
  };

  const handleFileUpload = async (e, fieldName = 'image', reportIdx = null) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (fieldName === 'labReportUrl') {
      if (!file.type.match(/^(application\/pdf|image\/(jpeg|jpg|png|webp))$/i)) {
        toast.error('Only PDF documents and image files are supported for Lab Reports');
        return;
      }
    } else {
      if (!file.type.match(/^image\/(jpeg|jpg|png|webp)$/i)) {
        toast.error('Only JPG, JPEG, PNG, or WEBP images are supported');
        return;
      }
    }

    if (file.size > 15 * 1024 * 1024) {
      toast.error('File size exceeds 15MB limit');
      return;
    }

    if (fieldName === 'image') setUploadingMain(true);
    else if (fieldName === 'secondaryImage') setUploadingSec(true);
    else if (fieldName === 'labReportUrl') setUploadingReport(true);

    const reader = new FileReader();
    reader.readAsDataURL(file);
    reader.onloadend = async () => {
      try {
        const base64Data = reader.result;
        const res = await api.post('/upload', { image: base64Data });
        if (res.data && res.data.url) {
          if (fieldName === 'labReportUrl' && reportIdx !== null) {
            setFormData((prev) => ({
              ...prev,
              labReports: prev.labReports.map((r, i) => (i === reportIdx ? { ...r, url: res.data.url } : r)),
            }));
          } else {
            setFormData((prev) => ({ ...prev, [fieldName]: res.data.url }));
          }
          toast.success(fieldName === 'labReportUrl' ? 'Lab report uploaded successfully!' : 'Image uploaded successfully!');
        } else {
          toast.error('File upload failed');
        }
      } catch (err) {
        console.error('File upload error:', err);
        const serverMsg = err.response?.data?.message || err.message || 'Upload failed';
        toast.error(`Upload failed: ${serverMsg}`);
      } finally {
        if (fieldName === 'image') setUploadingMain(false);
        else if (fieldName === 'secondaryImage') setUploadingSec(false);
        else if (fieldName === 'labReportUrl') setUploadingReport(false);
      }
    };
  };

  // Badge helpers
  // Badges are display-only — they never change Bestseller section membership
  const togglePresetBadge = (badgeName) => {
    setBadgesList((prev) => (prev.includes(badgeName) ? prev.filter((b) => b !== badgeName) : [...prev, badgeName]));
  };

  const addCustomBadge = () => {
    const clean = customBadgeInput.trim();
    if (!clean) return;
    if (/best\s*seller/i.test(clean)) {
      toast.error('Use the "Bestseller Product" dropdown instead of a badge.');
    } else if (!badgesList.includes(clean)) {
      setBadgesList([...badgesList, clean]);
    }
    setCustomBadgeInput('');
  };

  const removeBadge = (badgeName) => {
    setBadgesList(badgesList.filter((b) => b !== badgeName));
  };

  // Ingredient helpers
  const addSingleIngredient = () => {
    const clean = newIngredientInput.trim();
    if (!clean) return;
    if (!ingredientsList.includes(clean)) {
      setIngredientsList([...ingredientsList, clean]);
    }
    setNewIngredientInput('');
  };

  const removeIngredient = (index) => {
    setIngredientsList(ingredientsList.filter((_, i) => i !== index));
  };

  const handleBulkIngredients = () => {
    if (!bulkIngredientsInput.trim()) return;
    const splitItems = bulkIngredientsInput
      .split(/[,;\n]+/)
      .map((s) => s.trim())
      .filter((s) => s.length > 0);

    const merged = Array.from(new Set([...ingredientsList, ...splitItems]));
    setIngredientsList(merged);
    setBulkIngredientsInput('');
    toast.success(`Added ${splitItems.length} ingredients.`);
  };

  // Ingredient Drag & Drop Handlers
  const handleIngredientDragStart = (e, index) => {
    setDraggedIngredientIdx(index);
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', String(index));
  };

  const handleIngredientDragOver = (e, index) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    if (dropTargetIngredientIdx !== index) {
      setDropTargetIngredientIdx(index);
    }
  };

  const handleIngredientDrop = (e, dropIndex) => {
    e.preventDefault();
    if (draggedIngredientIdx === null || draggedIngredientIdx === dropIndex) {
      setDraggedIngredientIdx(null);
      setDropTargetIngredientIdx(null);
      return;
    }
    const updated = [...ingredientsList];
    const [movedItem] = updated.splice(draggedIngredientIdx, 1);
    updated.splice(dropIndex, 0, movedItem);
    setIngredientsList(updated);
    setDraggedIngredientIdx(null);
    setDropTargetIngredientIdx(null);
  };

  const handleIngredientDragEnd = () => {
    setDraggedIngredientIdx(null);
    setDropTargetIngredientIdx(null);
  };

  // Nutrition Facts Drag & Drop Handlers
  const handleNutritionDragStart = (e, key) => {
    setDraggedNutritionKey(key);
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', key);
  };

  const handleNutritionDragOver = (e, key) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    if (dropTargetNutritionKey !== key) {
      setDropTargetNutritionKey(key);
    }
  };

  const handleNutritionDrop = (e, targetKey) => {
    e.preventDefault();
    if (!draggedNutritionKey || draggedNutritionKey === targetKey) {
      setDraggedNutritionKey(null);
      setDropTargetNutritionKey(null);
      return;
    }
    const entries = Object.entries(nutritionMap);
    const fromIdx = entries.findIndex(([k]) => k === draggedNutritionKey);
    const toIdx = entries.findIndex(([k]) => k === targetKey);
    if (fromIdx >= 0 && toIdx >= 0) {
      const [moved] = entries.splice(fromIdx, 1);
      entries.splice(toIdx, 0, moved);
      const newMap = {};
      entries.forEach(([k, v]) => {
        newMap[k] = v;
      });
      setNutritionMap(newMap);
    }
    setDraggedNutritionKey(null);
    setDropTargetNutritionKey(null);
  };

  const handleNutritionDragEnd = () => {
    setDraggedNutritionKey(null);
    setDropTargetNutritionKey(null);
  };

  /**
   * Moves a configured nutrition card up (-1) or down (+1) by one position.
   */
  const handleMoveNutritionField = (index, direction) => {
    const entries = Object.entries(nutritionMap);
    const targetIdx = index + direction;
    if (targetIdx < 0 || targetIdx >= entries.length) return;
    const updated = [...entries];
    const [moved] = updated.splice(index, 1);
    updated.splice(targetIdx, 0, moved);
    const reorderedMap = {};
    updated.forEach(([k, v]) => {
      reorderedMap[k] = v;
    });
    setNutritionMap(reorderedMap);
  };

  // Secondary Keywords Handlers
  const addSingleSecondaryKeyword = () => {
    const clean = newSecondaryKeywordInput.trim();
    if (!clean) return;
    if (!secondaryKeywordsList.some((k) => k.toLowerCase() === clean.toLowerCase())) {
      setSecondaryKeywordsList([...secondaryKeywordsList, clean]);
    }
    setNewSecondaryKeywordInput('');
  };

  const removeSecondaryKeyword = (index) => {
    setSecondaryKeywordsList(secondaryKeywordsList.filter((_, i) => i !== index));
  };

  const handleBulkSecondaryKeywords = () => {
    if (!bulkSecondaryKeywordsInput.trim()) return;
    const splitItems = bulkSecondaryKeywordsInput
      .split(/[,;\n]+/)
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
    const merged = [...secondaryKeywordsList];
    splitItems.forEach((item) => {
      if (!merged.some((k) => k.toLowerCase() === item.toLowerCase())) {
        merged.push(item);
      }
    });
    setSecondaryKeywordsList(merged);
    setBulkSecondaryKeywordsInput('');
    toast.success(`Added ${splitItems.length} secondary keyword(s).`);
  };

  // Benefit helpers
  const addBenefit = () => {
    const clean = newBenefitInput.trim();
    if (!clean) return;
    if (!benefitsList.includes(clean)) {
      setBenefitsList([...benefitsList, clean]);
    }
    setNewBenefitInput('');
  };

  const removeBenefit = (index) => {
    setBenefitsList(benefitsList.filter((_, i) => i !== index));
  };

  // Nutrition helpers
  const toggleNutritionField = (item) => {
    const exists = !!nutritionMap[item.key];
    const updated = { ...nutritionMap };
    if (exists) {
      delete updated[item.key];
    } else {
      updated[item.key] = { label: item.label, value: '', unit: item.unit };
    }
    setNutritionMap(updated);
  };

  const updateNutritionValue = (key, val) => {
    setNutritionMap((prev) => ({
      ...prev,
      [key]: { ...prev[key], value: val },
    }));
  };

  const updateNutritionUnit = (key, unitVal) => {
    setNutritionMap((prev) => ({
      ...prev,
      [key]: { ...prev[key], unit: unitVal },
    }));
  };

  const removeNutritionField = (key) => {
    const updated = { ...nutritionMap };
    delete updated[key];
    setNutritionMap(updated);
  };

  const addCustomNutritionField = () => {
    const cleanLabel = customNutritionLabel.trim();
    if (!cleanLabel) {
      toast.error('Please enter a nutrition field label.');
      return;
    }
    const customKey = `custom_${cleanLabel.toLowerCase().replace(/[^a-z0-9]+/g, '_')}_${Date.now().toString().slice(-4)}`;
    setNutritionMap((prev) => ({
      ...prev,
      [customKey]: {
        label: cleanLabel,
        value: customNutritionValue,
        unit: customNutritionUnit || 'g',
      },
    }));
    setCustomNutritionLabel('');
    setCustomNutritionValue('');
    setCustomNutritionUnit('g');
    toast.success(`Added custom nutrition field: ${cleanLabel}`);
  };

  // Variant helpers
  const handleVariantChange = (index, field, value) => {
    const updated = [...formData.variants];
    const current = { ...updated[index], [field]: value };

    if (field === 'originalPrice' || field === 'discountType' || field === 'discountValue') {
      const orig = field === 'originalPrice' ? value : current.originalPrice;
      const dType = field === 'discountType' ? value : (current.discountType || 'none');
      const dVal = field === 'discountValue' ? value : (current.discountValue || '');
      current.price = computeBasePrice(orig, dType, dVal);
    }

    updated[index] = current;
    setFormData((prev) => ({ ...prev, variants: updated }));
  };

  const addVariant = () => {
    setFormData((prev) => ({
      ...prev,
      variants: [
        ...prev.variants,
        {
          name: '',
          weight: '',
          originalPrice: '',
          discountType: 'none',
          discountValue: '',
          price: '',
          isAvailable: true,
          shippingWeight: '',
          sku: '',
        },
      ],
    }));
  };

  const removeVariant = (index) => {
    const updated = formData.variants.filter((_, i) => i !== index);
    setFormData({ ...formData, variants: updated });
  };

  // Variant Drag & Drop Handlers
  const handleVariantDragStart = (e, index) => {
    setDraggedVariantIdx(index);
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', String(index));
  };

  const handleVariantDragOver = (e, index) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    if (dropTargetVariantIdx !== index) {
      setDropTargetVariantIdx(index);
    }
  };

  const handleVariantDrop = (e, dropIndex) => {
    e.preventDefault();
    if (draggedVariantIdx === null || draggedVariantIdx === dropIndex) {
      setDraggedVariantIdx(null);
      setDropTargetVariantIdx(null);
      return;
    }
    const updated = [...(formData.variants || [])];
    const [movedItem] = updated.splice(draggedVariantIdx, 1);
    updated.splice(dropIndex, 0, movedItem);
    setFormData((prev) => ({ ...prev, variants: updated }));
    setDraggedVariantIdx(null);
    setDropTargetVariantIdx(null);
    toast.success('Variant display order updated.');
  };

  const handleVariantDragEnd = () => {
    setDraggedVariantIdx(null);
    setDropTargetVariantIdx(null);
  };

  const computeBasePrice = (origPrice, discType, discVal) => {
    const orig = parseFloat(origPrice);
    if (isNaN(orig) || orig <= 0) return '';

    const val = parseFloat(discVal) || 0;
    let finalPrice = orig;

    if (discType === 'percentage' && val > 0) {
      finalPrice = orig - (orig * val / 100);
    } else if (discType === 'fixed' && val > 0) {
      finalPrice = orig - val;
    }

    finalPrice = Math.max(0, Math.round(finalPrice * 100) / 100);
    return finalPrice.toString();
  };

  const handleOriginalPriceChange = (val) => {
    const newPrice = computeBasePrice(val, formData.discountType, formData.discountValue);
    setFormData((prev) => ({
      ...prev,
      originalPrice: val,
      price: newPrice,
    }));
  };

  const handleDiscountTypeChange = (type) => {
    const newPrice = computeBasePrice(formData.originalPrice, type, formData.discountValue);
    setFormData((prev) => ({
      ...prev,
      discountType: type,
      price: newPrice,
    }));
  };

  const handleDiscountValueChange = (val) => {
    const newPrice = computeBasePrice(formData.originalPrice, formData.discountType, val);
    setFormData((prev) => ({
      ...prev,
      discountValue: val,
      price: newPrice,
    }));
  };

  const calculatedFinalPrice = (() => {
    const base = Number(formData.price);
    if (!isNaN(base) && base >= 0) return base;
    return Number(formData.originalPrice) || 0;
  })();

  const calculatedOriginalPrice = (() => {
    const orig = Number(formData.originalPrice);
    if (!isNaN(orig) && orig > 0) return orig;
    return Number(formData.price) || 0;
  })();

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!formData.title || !formData.title.trim()) {
      toast.error('Product title is required.');
      return;
    }

    const basePriceNum = formData.price !== '' && formData.price !== null ? Number(formData.price) : null;
    const isVariantProduct = formData.variants && formData.variants.length > 0;

    if (!isVariantProduct) {
      if (basePriceNum === null || isNaN(basePriceNum)) {
        toast.error('Please enter a base price or add at least one variant.');
        return;
      }
    }

    setLoading(true);

    // The Bestseller dropdown alone decides the homepage Bestseller section; badges are saved as selected
    const isBestsellerActive = formData.isBestseller === true;
    const finalPayloadBadges = [...new Set(badgesList)].filter((b) => !/best\s*seller/i.test(String(b)));

    let updatedPayloadVariants = (Array.isArray(formData.variants) ? formData.variants : []).map((v, idx) => {
      const orig = Number(v.originalPrice);
      const pr = Number(v.price);
      const finalPrice = (!isNaN(pr) && pr >= 0) ? pr : ((!isNaN(orig) && orig > 0) ? orig : 0);
      const finalOrig = (!isNaN(orig) && orig > 0) ? orig : finalPrice;
      const shipWeight = v.shippingWeight !== '' && v.shippingWeight !== null && v.shippingWeight !== undefined ? Number(v.shippingWeight) : null;
      return {
        ...v,
        id: v.id || undefined,
        name: v.name || 'Standard Pack',
        weight: v.weight || 'Standard',
        originalPrice: finalOrig,
        original_price: finalOrig,
        discountType: v.discountType || 'none',
        discount_type: v.discountType || 'none',
        discountValue: v.discountValue !== '' && v.discountValue !== null && v.discountValue !== undefined ? Number(v.discountValue) : 0,
        discount_value: v.discountValue !== '' && v.discountValue !== null && v.discountValue !== undefined ? Number(v.discountValue) : 0,
        price: finalPrice,
        isAvailable: v.isAvailable !== false,
        is_available: v.isAvailable !== false,
        shippingWeight: shipWeight,
        shipping_weight: shipWeight,
        sku: v.sku || '',
        sort_order: idx + 1,
        sortOrder: idx + 1,
        display_order: idx + 1,
      };
    });

    const cleanLabReports = (formData.labReports || [])
      .map((r) => ({ title: String(r.title || '').trim(), url: String(r.url || '').trim() }))
      .filter((r) => r.url);

    const payload = {
      ...formData,
      shippingWeight: formData.shippingWeight !== '' && formData.shippingWeight !== null && formData.shippingWeight !== undefined ? Number(formData.shippingWeight) : null,
      shipping_weight: formData.shippingWeight !== '' && formData.shippingWeight !== null && formData.shippingWeight !== undefined ? Number(formData.shippingWeight) : null,
      variants: updatedPayloadVariants,
      isBestseller: isBestsellerActive,
      is_bestseller: isBestsellerActive,
      pieces: formData.pieces ? String(formData.pieces).trim() : '',
      netWeight: formData.netWeight ? String(formData.netWeight).trim() : '',
      net_weight: formData.netWeight ? String(formData.netWeight).trim() : '',
      badges: finalPayloadBadges,
      ingredients: ingredientsList,
      benefits: benefitsList,
      meta_title: formData.meta_title ? formData.meta_title.trim() : '',
      meta_description: formData.meta_description ? formData.meta_description.trim() : '',
      focus_keyword: formData.focus_keyword ? formData.focus_keyword.trim() : '',
      secondary_keywords: secondaryKeywordsList,
      seo_slug: formData.seo_slug ? formData.seo_slug.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)+/g, '') : '',
      nutritionFacts: {
        ...nutritionMap,
        nutrition_order: Object.keys(nutritionMap),
        variant_order: updatedPayloadVariants.map((v) => v.id || v.name || v.weight),
        pieces: formData.pieces ? String(formData.pieces).trim() : '',
        net_weight: formData.netWeight ? String(formData.netWeight).trim() : '',
        // shipping weight is sent as shippingWeight only — never inside nutritionFacts (shown to customers)
        base_price: basePriceNum,
        discount_type: formData.discountType || 'none',
        discount_value: Number(formData.discountValue) || 0,
      },
      price: calculatedFinalPrice,
      originalPrice: calculatedOriginalPrice,
      basePrice: basePriceNum,
      discountType: formData.discountType || 'none',
      discountValue: Number(formData.discountValue) || 0,
      isAvailable: formData.isAvailable !== false,
      is_available: formData.isAvailable !== false,
      delivery_option_id: formData.delivery_option_id || null,
      deliveryOptionId: formData.delivery_option_id || null,
      // Always include both category_id (UUID) and category (slug) for canonical mapping
      category_id: formData.category_id || '',
      category: formData.category || '',
      // Send full gallery so backend saves ALL images, not just primary + secondary
      images: galleryImages.length > 0 ? galleryImages : undefined,
      // All lab reports; the legacy single-report column mirrors the first one
      labReports: cleanLabReports,
      labReportUrl: cleanLabReports[0]?.url || '',
    };

    try {
      let savedProduct = null;
      if (isEdit) {
        const res = await api.put(`/products/${id}`, payload);
        savedProduct = res.data;
        toast.success('Product details updated successfully.');
      } else {
        const res = await api.post('/products', payload);
        savedProduct = res.data;
        toast.success('Product created successfully.');
      }

      const targetProductId = savedProduct?.id || savedProduct?._id || id;

      // Handle Pre-booking Config attach/update
      if (prebookingEnabled && targetProductId) {
        const pbPayload = {
          productId: targetProductId,
          title: formData.title,
          description: formData.description,
          price: basePriceNum || (formData.variants?.[0]?.price ? Number(formData.variants[0].price) : 0),
          originalPrice: Number(formData.originalPrice || basePriceNum || 0),
          category: formData.category,
          image: formData.image,
          launchDate: prebookingLaunchDate ? new Date(prebookingLaunchDate).toISOString() : new Date(Date.now() + 30 * 84600 * 1000).toISOString(),
          enabled: true,
          preorderEnabled: preorderAllowed,
          displayOrder: Number(prebookingDisplayOrder || 1),
          customHeading: formData.title,
          customDescription: formData.subtitle || formData.description,
        };

        if (existingPrebookingId) {
          await api.put(`/prebookings/${existingPrebookingId}`, pbPayload);
        } else {
          await api.post('/prebookings', pbPayload);
        }
      } else if (!prebookingEnabled && existingPrebookingId) {
        // Disable prebooking config
        await api.put(`/prebookings/${existingPrebookingId}`, { enabled: false });
      }

      refreshCategories();
      navigate(isPrebookQuery ? '/admin/prebookings' : '/admin/products');
    } catch (err) {
      console.error('Product save error:', err);
      toast.error(err.response?.data?.message || 'Failed to save product');
    } finally {
      setLoading(false);
    }
  };

  if (loadingDetails) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', minHeight: '40vh', gap: '1rem' }}>
        <RefreshCw size={24} className="animate-spin" color="#C68A3A" />
        <span style={{ fontSize: '0.88rem', color: '#665A52', fontWeight: '600' }}>Loading product details...</span>
      </div>
    );
  }

  return (
    <div style={{ maxWidth: '960px', margin: '0 auto', display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>

      {/* Back Link */}
      <Link
        to={isPrebookQuery ? "/admin/prebookings" : "/admin/products"}
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: '0.45rem',
          color: '#C68A3A',
          fontWeight: '800',
          fontSize: '0.85rem',
          textDecoration: 'none',
        }}
      >
        <ArrowLeft size={16} />
        <span>{isPrebookQuery ? 'Back to Pre-Bookings' : 'Back to Product Listing'}</span>
      </Link>

      <div className="admin-card" style={{ padding: '2rem' }}>
        <div style={{ borderBottom: '1px solid rgba(231, 222, 213, 0.65)', paddingBottom: '0.85rem', marginBottom: '1.5rem' }}>
          <p style={{ fontSize: '0.68rem', fontWeight: '700', textTransform: 'uppercase', color: '#665A52', letterSpacing: '0.07em', margin: '0 0 0.2rem 0' }}>
            {isEdit ? 'Modify Product Architecture' : 'New Product Entry'}
          </p>
          <h2 style={{ fontSize: 'clamp(1.15rem, 2.5vw, 1.45rem)', fontFamily: 'var(--font-serif)', color: '#21150F', fontWeight: '800', margin: 0, lineHeight: '1.25' }}>
            {isEdit ? 'Edit Product Details' : 'Add New Product'}
          </h2>
        </div>

        <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '2rem' }}>

          {/* ================================================================== */}
          {/* SECTION 1: BASIC INFORMATION */}
          {/* ================================================================== */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
            <h3 style={{ fontSize: '0.92rem', color: '#C68A3A', fontWeight: '850', margin: 0, textTransform: 'uppercase', letterSpacing: '0.06em', borderBottom: '1px solid rgba(231, 222, 213, 0.65)', paddingBottom: '0.4rem' }}>
              1. Basic Information
            </h3>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: '1.25rem' }}>
              <div>
                <label style={{ fontSize: '0.74rem', fontWeight: '800', color: '#4A3B2E', display: 'block', marginBottom: '0.45rem', textTransform: 'uppercase' }}>
                  Product Title / Name *
                </label>
                <input
                  type="text"
                  required
                  value={formData.title}
                  onChange={(e) => {
                    const val = e.target.value;
                    setFormData({
                      ...formData,
                      title: val,
                      slug: isEdit ? formData.slug : val.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)+/g, ''),
                    });
                  }}
                  placeholder="e.g. Cardamom Bajra Cookies"
                  className="admin-input"
                />
              </div>

              <div>
                <label style={{ fontSize: '0.74rem', fontWeight: '800', color: '#4A3B2E', display: 'block', marginBottom: '0.45rem', textTransform: 'uppercase' }}>
                  URL Slug *
                </label>
                <input
                  type="text"
                  required
                  value={formData.slug}
                  onChange={(e) => setFormData({ ...formData, slug: e.target.value })}
                  placeholder="cardamom-bajra-cookies"
                  className="admin-input"
                />
              </div>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: '1.25rem' }}>
              <div>
                <label style={{ fontSize: '0.74rem', fontWeight: '800', color: '#4A3B2E', display: 'block', marginBottom: '0.45rem', textTransform: 'uppercase' }}>
                  Category *
                </label>
                <select
                  value={formData.category_id || formData.category || ''}
                  onChange={(e) => {
                    const selectedId = e.target.value;
                    const selectedCat = categories.find(c => (c.id || c._id) === selectedId);
                    setFormData({
                      ...formData,
                      category_id: selectedId,
                      category: selectedCat ? (selectedCat.slug || selectedCat.name?.toLowerCase().replace(/\s+/g, '-') || selectedId) : formData.category,
                    });
                  }}
                  className="admin-input"
                  style={{ cursor: 'pointer' }}
                >
                  {categories.length > 0 ? (
                    categories.map((cat) => (
                      <option key={cat.id || cat._id || cat.slug} value={cat.id || cat._id}>{cat.name || cat.label}</option>
                    ))
                  ) : (
                    <option value="cookies">Cookies</option>
                  )}
                </select>
              </div>

              <div>
                <label style={{ fontSize: '0.74rem', fontWeight: '800', color: '#4A3B2E', display: 'block', marginBottom: '0.45rem', textTransform: 'uppercase' }}>
                  Subtitle / Short Tagline
                </label>
                <input
                  type="text"
                  value={formData.subtitle}
                  onChange={(e) => setFormData({ ...formData, subtitle: e.target.value })}
                  placeholder="e.g. Pearl millet cookies with green cardamom"
                  className="admin-input"
                />
              </div>
            </div>

            <div>
              <label style={{ fontSize: '0.74rem', fontWeight: '800', color: '#4A3B2E', display: 'block', marginBottom: '0.45rem', textTransform: 'uppercase' }}>
                Full Product Description *
              </label>
              <textarea
                rows={4}
                required
                value={formData.description}
                onChange={(e) => setFormData({ ...formData, description: e.target.value })}
                placeholder="Enter detailed description..."
                className="admin-input"
                style={{ resize: 'vertical' }}
              />
            </div>

            <div className="product-flags-grid" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '1.25rem', alignItems: 'start' }}>
              <div>
                <label style={{ fontSize: '0.74rem', fontWeight: '800', color: '#4A3B2E', display: 'block', marginBottom: '0.45rem', textTransform: 'uppercase' }}>
                  Catalog Status
                </label>
                <select
                  value={formData.status}
                  onChange={(e) => setFormData({ ...formData, status: e.target.value })}
                  className="admin-input"
                >
                  <option value="active">Active (Visible in Store)</option>
                  <option value="inactive">Inactive (Hidden)</option>
                </select>
              </div>

              <div>
                <label style={{ fontSize: '0.74rem', fontWeight: '800', color: '#4A3B2E', display: 'block', marginBottom: '0.45rem', textTransform: 'uppercase' }}>
                  Featured Product
                </label>
                <select
                  value={formData.isFeatured ? 'true' : 'false'}
                  onChange={(e) => setFormData({ ...formData, isFeatured: e.target.value === 'true' })}
                  className="admin-input"
                >
                  <option value="true">YES (Show in Featured Grid)</option>
                  <option value="false">NO (Standard Item)</option>
                </select>
              </div>

              <div>
                <label style={{ fontSize: '0.74rem', fontWeight: '800', color: '#4A3B2E', display: 'block', marginBottom: '0.45rem', textTransform: 'uppercase' }}>
                  Bestseller Product
                </label>
                <select
                  value={formData.isBestseller ? 'true' : 'false'}
                  onChange={(e) => setFormData({ ...formData, isBestseller: e.target.value === 'true' })}
                  className="admin-input"
                >
                  <option value="true">🔥 YES (Bestseller Section)</option>
                  <option value="false">NO (Standard Item)</option>
                </select>
              </div>

              <div>
                <label style={{ fontSize: '0.74rem', fontWeight: '800', color: '#4A3B2E', display: 'block', marginBottom: '0.45rem', textTransform: 'uppercase' }}>
                  Product Availability
                </label>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem', flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={formData.isAvailable !== false}
                    onClick={() => setFormData({ ...formData, isAvailable: !(formData.isAvailable !== false) })}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '0.55rem',
                      padding: '0.55rem 0.95rem',
                      borderRadius: '10px',
                      border: formData.isAvailable !== false ? '1.5px solid #2F6B3A' : '1.5px solid #C62828',
                      backgroundColor: formData.isAvailable !== false ? '#E3EEDC' : '#FEE2E2',
                      color: formData.isAvailable !== false ? '#166534' : '#991B1B',
                      fontWeight: '800',
                      fontSize: '0.8rem',
                      cursor: 'pointer',
                      width: '100%',
                      justifyContent: 'space-between',
                      transition: 'all 0.15s ease',
                    }}
                  >
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.45rem' }}>
                      <span
                        style={{
                          width: '9px',
                          height: '9px',
                          borderRadius: '50%',
                          backgroundColor: formData.isAvailable !== false ? '#16A34A' : '#DC2626',
                          display: 'inline-block',
                        }}
                      />
                      {formData.isAvailable !== false ? 'Available' : 'Unavailable'}
                    </span>
                    <span style={{ fontSize: '0.68rem', opacity: 0.85, textTransform: 'uppercase' }}>
                      {formData.isAvailable !== false ? 'Click to Pause' : 'Click to Enable'}
                    </span>
                  </button>
                </div>
              </div>

              {/* Delivery Availability (dynamic per-product display label) */}
              <div style={{ gridColumn: '1 / -1' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.45rem', gap: '0.5rem', flexWrap: 'wrap' }}>
                  <label style={{ fontSize: '0.74rem', fontWeight: '800', color: '#4A3B2E', textTransform: 'uppercase', margin: 0 }}>
                    Delivery Availability
                  </label>
                  <button
                    type="button"
                    onClick={() => {
                      setShowAddDeliveryOption((v) => !v);
                      setDeliveryOptionError('');
                    }}
                    style={{
                      background: 'none',
                      border: 'none',
                      color: '#2F6B3A',
                      fontSize: '0.76rem',
                      fontWeight: '800',
                      cursor: 'pointer',
                      padding: 0,
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '0.25rem',
                    }}
                  >
                    <Plus size={13} />
                    <span>Add New Delivery Option</span>
                  </button>
                </div>
                <select
                  value={formData.delivery_option_id || ''}
                  onChange={(e) => setFormData({ ...formData, delivery_option_id: e.target.value })}
                  className="admin-input"
                  disabled={deliveryOptionsLoading}
                >
                  <option value="">All India Delivery Available (Default)</option>
                  {deliveryOptions.map((opt) => (
                    <option key={opt.id} value={opt.isDefaultFallback ? '' : opt.id}>
                      {opt.name}
                    </option>
                  ))}
                </select>

                {showAddDeliveryOption && (
                  <div
                    style={{
                      marginTop: '0.65rem',
                      padding: '0.85rem',
                      borderRadius: '10px',
                      backgroundColor: 'var(--admin-surface-card)',
                      border: '1px solid rgba(198, 138, 58, 0.45)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '0.55rem',
                    }}
                  >
                    <input
                      type="text"
                      value={newDeliveryOptionName}
                      onChange={(e) => {
                        setNewDeliveryOptionName(e.target.value);
                        if (deliveryOptionError) setDeliveryOptionError('');
                      }}
                      placeholder="e.g. Mumbai Delivery Available"
                      className="admin-input"
                      maxLength={120}
                      disabled={savingDeliveryOption}
                    />
                    {deliveryOptionError && (
                      <div role="alert" style={{ fontSize: '0.74rem', color: '#C62828', fontWeight: '700' }}>
                        {deliveryOptionError}
                      </div>
                    )}
                    <div style={{ display: 'flex', gap: '0.5rem', justifyContent: 'flex-end' }}>
                      <button
                        type="button"
                        onClick={() => {
                          setShowAddDeliveryOption(false);
                          setNewDeliveryOptionName('');
                          setDeliveryOptionError('');
                        }}
                        className="admin-btn-secondary"
                        style={{ padding: '0.4rem 0.9rem', fontSize: '0.78rem' }}
                        disabled={savingDeliveryOption}
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        onClick={handleSaveNewDeliveryOption}
                        className="admin-btn-primary"
                        style={{ padding: '0.4rem 0.9rem', fontSize: '0.78rem' }}
                        disabled={savingDeliveryOption}
                      >
                        {savingDeliveryOption ? 'Saving...' : 'Save'}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* ================================================================== */}
          {/* SECTION 2: PRODUCT MULTI-IMAGE GALLERY */}
          {/* ================================================================== */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem', backgroundColor: 'var(--admin-surface-elevated)', padding: '1.25rem', borderRadius: '14px', border: '1px solid rgba(231, 222, 213, 0.65)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem', borderBottom: '1px solid rgba(231, 222, 213, 0.65)', paddingBottom: '0.5rem' }}>
              <div>
                <h3 style={{ fontSize: '0.92rem', color: '#C68A3A', fontWeight: '850', margin: 0, textTransform: 'uppercase', letterSpacing: '0.06em' }}>
                  2. Product Images Multi-Gallery ({galleryImages.length})
                </h3>
                <p style={{ fontSize: '0.75rem', color: '#665A52', margin: '0.2rem 0 0 0' }}>
                  Upload multiple product images. Set primary image, reorder, or remove images.
                </p>
              </div>

              <label
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '0.4rem',
                  padding: '0.55rem 1.15rem',
                  backgroundColor: '#C68A3A',
                  color: '#ffffff',
                  borderRadius: '999px',
                  fontSize: '0.8rem',
                  fontWeight: '800',
                  cursor: uploadingGallery ? 'not-allowed' : 'pointer',
                  boxShadow: '0 4px 12px rgba(39, 76, 55, 0.3)',
                  transition: 'all 0.2s ease',
                }}
              >
                <Upload size={15} />
                <span>{uploadingGallery ? (uploadProgressText || 'Uploading...') : '+ Upload Images'}</span>
                <input
                  type="file"
                  multiple
                  accept="image/jpeg,image/png,image/webp"
                  onChange={handleMultiFileUpload}
                  style={{ display: 'none' }}
                  disabled={uploadingGallery}
                />
              </label>
            </div>

            {/* Quick URL input bar */}
            <div style={{ display: 'flex', gap: '0.5rem' }}>
              <input
                type="text"
                placeholder="Or paste image URL and press Enter to add..."
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    const val = e.target.value.trim();
                    if (!val) return;
                    const isFirst = galleryImages.length === 0;
                    const nextList = [...galleryImages, {
                      id: `img-url-${Date.now()}`,
                      image_url: val,
                      public_id: '',
                      sort_order: galleryImages.length,
                      is_primary: isFirst,
                      alt_text: '',
                    }];
                    setGalleryImages(nextList);
                    e.target.value = '';
                    toast.success('Image URL added to gallery');
                  }
                }}
                className="admin-input"
                style={{ flex: 1, fontSize: '0.8rem' }}
              />
            </div>

            {/* Gallery Thumbnails Display */}
            {galleryImages.length > 0 ? (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(140px, 1fr))', gap: '1rem', marginTop: '0.5rem' }}>
                {galleryImages.map((imgObj, idx) => {
                  const isPrimary = imgObj.is_primary;
                  return (
                    <div
                      key={imgObj.id || idx}
                      style={{
                        position: 'relative',
                        borderRadius: '12px',
                        overflow: 'hidden',
                        backgroundColor: 'var(--admin-surface-card)',
                        border: isPrimary ? '2px solid #C68A3A' : '1px solid rgba(231, 222, 213, 0.65)',
                        boxShadow: isPrimary ? '0 0 14px rgba(39, 76, 55, 0.35)' : 'none',
                        display: 'flex',
                        flexDirection: 'column',
                        transition: 'all 0.2s ease'
                      }}
                    >
                      {/* Image Thumbnail Box */}
                      <div style={{ position: 'relative', width: '100%', paddingTop: '100%', backgroundColor: '#000' }}>
                        <img
                          src={imgObj.image_url}
                          alt={imgObj.alt_text || `Product image ${idx + 1}`}
                          style={{ position: 'absolute', top: 0, left: 0, width: '100%', height: '100%', objectFit: 'cover' }}
                        />
                        {/* Primary Badge */}
                        {isPrimary ? (
                          <span
                            style={{
                              position: 'absolute',
                              top: '6px',
                              left: '6px',
                              backgroundColor: '#C68A3A',
                              color: '#FFF',
                              fontSize: '0.62rem',
                              fontWeight: '900',
                              padding: '0.2rem 0.5rem',
                              borderRadius: '999px',
                              letterSpacing: '0.04em',
                              boxShadow: '0 2px 6px rgba(0,0,0,0.5)',
                              display: 'flex',
                              alignItems: 'center',
                              gap: '0.25rem'
                            }}
                          >
                            <Star size={10} fill="#FFF" /> PRIMARY
                          </span>
                        ) : (
                          <button
                            type="button"
                            onClick={() => handleSetPrimaryImage(idx)}
                            style={{
                              position: 'absolute',
                              top: '6px',
                              left: '6px',
                              backgroundColor: 'rgba(0,0,0,0.75)',
                              color: '#b9cd94',
                              border: '1px solid rgba(185, 205, 148, 0.5)',
                              borderRadius: '999px',
                              padding: '0.2rem 0.5rem',
                              fontSize: '0.6rem',
                              fontWeight: '800',
                              cursor: 'pointer',
                              backdropFilter: 'blur(4px)'
                            }}
                          >
                            Set Primary
                          </button>
                        )}

                        {/* Remove Button */}
                        <button
                          type="button"
                          onClick={() => handleRemoveGalleryImage(idx)}
                          style={{
                            position: 'absolute',
                            top: '6px',
                            right: '6px',
                            backgroundColor: 'rgba(239, 68, 68, 0.9)',
                            border: 'none',
                            color: '#FFF',
                            borderRadius: '50%',
                            width: '24px',
                            height: '24px',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            cursor: 'pointer',
                            boxShadow: '0 2px 6px rgba(0,0,0,0.4)'
                          }}
                          title="Remove Image"
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>

                      {/* Controls Footer */}
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '0.4rem 0.6rem', backgroundColor: 'var(--admin-surface-card)', borderTop: '1px solid rgba(231, 222, 213, 0.65)' }}>
                        <span style={{ fontSize: '0.65rem', fontWeight: '800', color: '#665A52' }}>
                          #{idx + 1}
                        </span>
                        <div style={{ display: 'flex', gap: '0.25rem' }}>
                          <button
                            type="button"
                            disabled={idx === 0}
                            onClick={() => handleMoveImage(idx, -1)}
                            style={{ background: 'none', border: 'none', color: idx === 0 ? 'rgba(231, 222, 213, 0.65)' : '#21150F', cursor: idx === 0 ? 'default' : 'pointer', padding: '2px' }}
                            title="Move Left/Up"
                          >
                            <ArrowUp size={14} />
                          </button>
                          <button
                            type="button"
                            disabled={idx === galleryImages.length - 1}
                            onClick={() => handleMoveImage(idx, 1)}
                            style={{ background: 'none', border: 'none', color: idx === galleryImages.length - 1 ? 'rgba(231, 222, 213, 0.65)' : '#21150F', cursor: idx === galleryImages.length - 1 ? 'default' : 'pointer', padding: '2px' }}
                            title="Move Right/Down"
                          >
                            <ArrowDown size={14} />
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div style={{ textAlign: 'center', padding: '2rem 1rem', border: '2px dashed rgba(231, 222, 213, 0.65)', borderRadius: '12px', color: '#665A52' }}>
                <ImageIcon size={32} style={{ marginBottom: '0.5rem', opacity: 0.6 }} />
                <p style={{ fontSize: '0.85rem', fontWeight: '700', margin: '0 0 0.25rem 0' }}>No product gallery images uploaded yet</p>
                <p style={{ fontSize: '0.75rem', margin: 0 }}>Click "+ Upload Images" above or paste an image URL.</p>
              </div>
            )}
          </div>

          {/* ================================================================== */}
          {/* SECTION 3: PRODUCT BADGES */}
          {/* ================================================================== */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
            <h3 style={{ fontSize: '0.92rem', color: '#C68A3A', fontWeight: '850', margin: 0, textTransform: 'uppercase', letterSpacing: '0.06em', borderBottom: '1px solid rgba(231, 222, 213, 0.65)', paddingBottom: '0.4rem' }}>
              3. Product Badges
            </h3>
            <p style={{ fontSize: '0.75rem', color: '#665A52', margin: 0 }}>
              Select relevant highlight badges to display on product cards and detail pages.
            </p>

            {/* Presets Checklist */}
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.65rem' }}>
              {PRESET_BADGES.map((badgeName) => {
                const isSelected = badgesList.includes(badgeName);
                return (
                  <button
                    key={badgeName}
                    type="button"
                    onClick={() => togglePresetBadge(badgeName)}
                    style={{
                      padding: '0.45rem 0.85rem',
                      borderRadius: '20px',
                      fontSize: '0.78rem',
                      fontWeight: '800',
                      cursor: 'pointer',
                      border: isSelected ? '1.5px solid #C68A3A' : '1px solid rgba(231, 222, 213, 0.65)',
                      backgroundColor: isSelected ? 'rgba(39, 76, 55, 0.25)' : 'var(--admin-surface-elevated)',
                      color: isSelected ? '#C68A3A' : '#665A52',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '0.35rem',
                      transition: 'all 0.2s ease',
                    }}
                  >
                    {isSelected ? <CheckSquare size={14} color="#C68A3A" /> : <Square size={14} />}
                    <span>{badgeName}</span>
                  </button>
                );
              })}
            </div>

            {/* Active Badges Tags & Custom Entry */}
            <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
              <input
                type="text"
                value={customBadgeInput}
                onChange={(e) => setCustomBadgeInput(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addCustomBadge(); } }}
                placeholder="Add custom badge..."
                className="admin-input"
                style={{ flex: 1, maxWidth: '280px' }}
              />
              <button type="button" onClick={addCustomBadge} className="admin-btn-secondary" style={{ padding: '0.6rem 0.85rem', fontSize: '0.78rem' }}>
                <Plus size={14} /> Add Badge
              </button>
            </div>

            {badgesList.length > 0 && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.45rem', marginTop: '0.25rem' }}>
                {badgesList.map((b) => (
                  <span key={b} style={{ backgroundColor: '#C68A3A', color: '#FFF', fontSize: '0.72rem', fontWeight: '800', padding: '0.25rem 0.65rem', borderRadius: '12px', display: 'inline-flex', alignItems: 'center', gap: '0.3rem' }}>
                    {b}
                    <X size={12} style={{ cursor: 'pointer' }} onClick={() => removeBadge(b)} />
                  </span>
                ))}
              </div>
            )}
          </div>

          {/* ================================================================== */}
          {/* SECTION 4: INGREDIENTS */}
          {/* ================================================================== */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem', backgroundColor: 'var(--admin-surface-elevated)', padding: '1.25rem', borderRadius: '14px', border: '1px solid rgba(231, 222, 213, 0.65)' }}>
            <h3 style={{ fontSize: '0.92rem', color: '#C68A3A', fontWeight: '850', margin: 0, textTransform: 'uppercase', letterSpacing: '0.06em', borderBottom: '1px solid rgba(231, 222, 213, 0.65)', paddingBottom: '0.4rem' }}>
              4. Ingredients
            </h3>
            <p style={{ fontSize: '0.75rem', color: '#665A52', margin: 0 }}>
              Add handcrafted ingredients that will display on the Product Detail page.
            </p>

            {/* Single Add & Chip Display */}
            <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
              <input
                type="text"
                value={newIngredientInput}
                onChange={(e) => setNewIngredientInput(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addSingleIngredient(); } }}
                placeholder="e.g. Organic Bajra Flour"
                className="admin-input"
                style={{ flex: 1 }}
              />
              <button type="button" onClick={addSingleIngredient} className="admin-btn-secondary" style={{ padding: '0.65rem 1rem', fontSize: '0.78rem' }}>
                <Plus size={14} /> Add Ingredient
              </button>
            </div>

            {/* Bulk Import */}
            <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
              <input
                type="text"
                value={bulkIngredientsInput}
                onChange={(e) => setBulkIngredientsInput(e.target.value)}
                placeholder="Or paste comma-separated ingredients..."
                className="admin-input"
                style={{ flex: 1, fontSize: '0.8rem' }}
              />
              <button type="button" onClick={handleBulkIngredients} className="admin-btn-secondary" style={{ padding: '0.65rem 0.85rem', fontSize: '0.78rem' }}>
                Bulk Import
              </button>
            </div>

            {/* Ingredient Chips List with Drag & Drop Reordering */}
            {ingredientsList.length > 0 ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.45rem', marginTop: '0.25rem' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span style={{ fontSize: '0.72rem', fontWeight: '800', color: '#4A3B2E', textTransform: 'uppercase' }}>
                    Ingredient Display Order ({ingredientsList.length})
                  </span>
                  <span style={{ fontSize: '0.7rem', color: '#8C5E38', fontStyle: 'italic', display: 'flex', alignItems: 'center', gap: '0.3rem' }}>
                    <GripVertical size={12} /> Drag chips to rearrange customer display order
                  </span>
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem' }}>
                  {ingredientsList.map((ing, idx) => {
                    const isDragging = draggedIngredientIdx === idx;
                    const isDropTarget = dropTargetIngredientIdx === idx && !isDragging;
                    return (
                      <span
                        key={idx}
                        draggable
                        onDragStart={(e) => handleIngredientDragStart(e, idx)}
                        onDragOver={(e) => handleIngredientDragOver(e, idx)}
                        onDrop={(e) => handleIngredientDrop(e, idx)}
                        onDragEnd={handleIngredientDragEnd}
                        title="Click and drag to reorder"
                        style={{
                          padding: '0.4rem 0.75rem',
                          borderRadius: '8px',
                          backgroundColor: isDropTarget ? 'rgba(47, 107, 58, 0.12)' : (isDragging ? 'rgba(198, 138, 58, 0.15)' : 'var(--admin-surface-card)'),
                          border: isDropTarget
                            ? '2px solid #2F6B3A'
                            : (isDragging ? '1.5px dashed #C68A3A' : '1px solid rgba(231, 222, 213, 0.75)'),
                          color: '#21150F',
                          fontSize: '0.8rem',
                          fontWeight: '700',
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '0.45rem',
                          cursor: isDragging ? 'grabbing' : 'grab',
                          opacity: isDragging ? 0.45 : 1,
                          transform: isDragging ? 'scale(0.96)' : (isDropTarget ? 'scale(1.04)' : 'none'),
                          transition: 'transform 0.15s ease, background-color 0.15s ease, border 0.15s ease',
                          boxShadow: isDropTarget ? '0 0 10px rgba(47, 107, 58, 0.25)' : 'none',
                          userSelect: 'none',
                        }}
                      >
                        <GripVertical size={13} style={{ color: '#8C5E38', opacity: 0.75 }} />
                        <span style={{ color: '#8C5E38', fontSize: '0.72rem', fontWeight: '800' }}>#{idx + 1}</span>
                        <span>{ing}</span>
                        <X
                          size={13}
                          color="#C62828"
                          style={{ cursor: 'pointer', marginLeft: '0.2rem' }}
                          onClick={(e) => {
                            e.stopPropagation();
                            removeIngredient(idx);
                          }}
                          title="Remove ingredient"
                        />
                      </span>
                    );
                  })}
                </div>
              </div>
            ) : (
              <div style={{ fontSize: '0.75rem', color: '#665A52', fontStyle: 'italic' }}>
                No ingredients added yet.
              </div>
            )}
          </div>

          {/* ================================================================== */}
          {/* SECTION 5: NUTRITION FACTS */}
          {/* ================================================================== */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '1.15rem', backgroundColor: 'var(--admin-surface-elevated)', padding: '1.25rem', borderRadius: '14px', border: '1px solid rgba(231, 222, 213, 0.65)' }}>
            <div>
              <h3 style={{ fontSize: '0.92rem', color: '#C68A3A', fontWeight: '850', margin: 0, textTransform: 'uppercase', letterSpacing: '0.06em', borderBottom: '1px solid rgba(231, 222, 213, 0.65)', paddingBottom: '0.4rem' }}>
                5. Nutrition Facts
              </h3>
              <p style={{ fontSize: '0.75rem', color: '#665A52', margin: '0.35rem 0 0 0' }}>
                Add the nutritional information that should appear on the product page and Nutrition section. Select only the fields that apply.
              </p>
            </div>

            {/* Selectable Nutrition Fields Checklist */}
            <div>
              <label style={{ fontSize: '0.72rem', fontWeight: '800', color: '#4A3B2E', display: 'block', marginBottom: '0.45rem', textTransform: 'uppercase' }}>
                Select Relevant Nutrition Fields
              </label>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(180px, 1fr))', gap: '0.5rem' }}>
                {PREDEFINED_NUTRITION_LIST.map((item) => {
                  const isChecked = !!nutritionMap[item.key];
                  return (
                    <button
                      key={item.key}
                      type="button"
                      onClick={() => toggleNutritionField(item)}
                      style={{
                        padding: '0.45rem 0.65rem',
                        borderRadius: '8px',
                        fontSize: '0.76rem',
                        fontWeight: '700',
                        textAlign: 'left',
                        cursor: 'pointer',
                        border: isChecked ? '1.5px solid #C68A3A' : '1px solid rgba(231, 222, 213, 0.65)',
                        backgroundColor: isChecked ? 'rgba(39, 76, 55, 0.25)' : 'var(--admin-surface-card)',
                        color: isChecked ? '#C68A3A' : '#665A52',
                        display: 'flex',
                        alignItems: 'center',
                        gap: '0.35rem',
                      }}
                    >
                      {isChecked ? <CheckSquare size={13} color="#C68A3A" /> : <Square size={13} />}
                      <span>{item.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Selected Nutrition Values Input Grid */}
            {Object.keys(nutritionMap).length > 0 ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem', borderTop: '1px dashed rgba(231, 222, 213, 0.65)', paddingTop: '1rem' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.4rem' }}>
                  <label style={{ fontSize: '0.72rem', fontWeight: '800', color: '#4A3B2E', textTransform: 'uppercase', margin: 0 }}>
                    Configured Nutrition Values &amp; Units
                  </label>
                  <span style={{ fontSize: '0.7rem', color: '#8C5E38', fontStyle: 'italic', display: 'flex', alignItems: 'center', gap: '0.3rem' }}>
                    <GripVertical size={12} /> Drag cards or use arrows to reorder display on Product Detail page
                  </span>
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: '0.85rem' }}>
                  {Object.entries(nutritionMap).map(([key, nObj], idx, entriesArr) => {
                    const isDragging = draggedNutritionKey === key;
                    const isDropTarget = dropTargetNutritionKey === key && !isDragging;
                    const isFirst = idx === 0;
                    const isLast = idx === entriesArr.length - 1;
                    return (
                      <div
                        key={key}
                        draggable
                        onDragStart={(e) => handleNutritionDragStart(e, key)}
                        onDragOver={(e) => handleNutritionDragOver(e, key)}
                        onDrop={(e) => handleNutritionDrop(e, key)}
                        onDragEnd={handleNutritionDragEnd}
                        style={{
                          padding: '0.75rem',
                          borderRadius: '10px',
                          backgroundColor: isDropTarget ? 'rgba(47, 107, 58, 0.08)' : (isDragging ? 'rgba(198, 138, 58, 0.12)' : 'var(--admin-surface-card)'),
                          border: isDropTarget
                            ? '2px solid #2F6B3A'
                            : (isDragging ? '1.5px dashed #C68A3A' : '1px solid rgba(231, 222, 213, 0.65)'),
                          display: 'flex',
                          flexDirection: 'column',
                          gap: '0.35rem',
                          opacity: isDragging ? 0.45 : 1,
                          transform: isDropTarget ? 'scale(1.02)' : 'none',
                          transition: 'all 0.15s ease',
                          cursor: isDragging ? 'grabbing' : 'default',
                          boxShadow: isDropTarget ? '0 0 10px rgba(47, 107, 58, 0.2)' : 'none',
                        }}
                      >
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.4rem' }}>
                          <span style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', fontSize: '0.78rem', fontWeight: '800', color: '#21150F', cursor: 'grab' }} title="Drag to reorder">
                            <GripVertical size={13} style={{ color: '#8C5E38', opacity: 0.8 }} />
                            <span style={{ color: '#8C5E38', fontSize: '0.7rem' }}>#{idx + 1}</span>
                            <span>{nObj.label}</span>
                          </span>
                          <div
                            style={{ display: 'flex', alignItems: 'center', gap: '0.25rem' }}
                            onMouseDown={(e) => e.stopPropagation()}
                            onTouchStart={(e) => e.stopPropagation()}
                          >
                            <button
                              type="button"
                              disabled={isFirst}
                              onClick={(e) => {
                                e.stopPropagation();
                                handleMoveNutritionField(idx, -1);
                              }}
                              aria-label={`Move ${nObj.label} up`}
                              title="Move Up"
                              style={{
                                background: 'none',
                                border: '1px solid rgba(231, 222, 213, 0.75)',
                                borderRadius: '6px',
                                color: isFirst ? 'rgba(102, 90, 82, 0.35)' : '#21150F',
                                cursor: isFirst ? 'default' : 'pointer',
                                minWidth: '28px',
                                minHeight: '28px',
                                display: 'inline-flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                padding: '2px',
                              }}
                            >
                              <ArrowUp size={14} />
                            </button>
                            <button
                              type="button"
                              disabled={isLast}
                              onClick={(e) => {
                                e.stopPropagation();
                                handleMoveNutritionField(idx, 1);
                              }}
                              aria-label={`Move ${nObj.label} down`}
                              title="Move Down"
                              style={{
                                background: 'none',
                                border: '1px solid rgba(231, 222, 213, 0.75)',
                                borderRadius: '6px',
                                color: isLast ? 'rgba(102, 90, 82, 0.35)' : '#21150F',
                                cursor: isLast ? 'default' : 'pointer',
                                minWidth: '28px',
                                minHeight: '28px',
                                display: 'inline-flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                padding: '2px',
                              }}
                            >
                              <ArrowDown size={14} />
                            </button>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                removeNutritionField(key);
                              }}
                              style={{ background: 'none', border: 'none', color: '#C62828', cursor: 'pointer', fontSize: '0.72rem', fontWeight: '700', padding: '0.25rem 0.35rem' }}
                            >
                              Remove
                            </button>
                          </div>
                        </div>

                        <div style={{ display: 'flex', gap: '0.45rem', alignItems: 'center' }}>
                          <input
                            type="number"
                            step="0.01"
                            value={nObj.value !== undefined ? nObj.value : ''}
                            onChange={(e) => updateNutritionValue(key, e.target.value)}
                            placeholder="e.g. 7.8"
                            className="admin-input"
                            style={{ flex: 1, padding: '0.4rem 0.6rem', fontSize: '0.85rem', fontWeight: '700' }}
                          />
                          <input
                            type="text"
                            value={nObj.unit || 'g'}
                            onChange={(e) => updateNutritionUnit(key, e.target.value)}
                            placeholder="unit"
                            className="admin-input"
                            style={{ width: '90px', padding: '0.4rem 0.6rem', fontSize: '0.8rem', textAlign: 'center' }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            ) : null}

            {/* Custom Nutrition Field Builder */}
            <div style={{ borderTop: '1px dashed rgba(231, 222, 213, 0.65)', paddingTop: '0.85rem' }}>
              <label style={{ fontSize: '0.72rem', fontWeight: '800', color: '#4A3B2E', display: 'block', marginBottom: '0.35rem', textTransform: 'uppercase' }}>
                Add Custom Nutrition Field
              </label>
              <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap', alignItems: 'center' }}>
                <input
                  type="text"
                  placeholder="Field name (e.g. Zinc)"
                  value={customNutritionLabel}
                  onChange={(e) => setCustomNutritionLabel(e.target.value)}
                  className="admin-input"
                  style={{ flex: 2, minWidth: '140px' }}
                />
                <input
                  type="number"
                  step="0.01"
                  placeholder="Value (e.g. 1.5)"
                  value={customNutritionValue}
                  onChange={(e) => setCustomNutritionValue(e.target.value)}
                  className="admin-input"
                  style={{ flex: 1, minWidth: '100px' }}
                />
                <input
                  type="text"
                  placeholder="Unit (mg)"
                  value={customNutritionUnit}
                  onChange={(e) => setCustomNutritionUnit(e.target.value)}
                  className="admin-input"
                  style={{ width: '80px' }}
                />
                <button type="button" onClick={addCustomNutritionField} className="admin-btn-secondary" style={{ padding: '0.55rem 0.85rem', fontSize: '0.78rem' }}>
                  <Plus size={14} /> Add Field
                </button>
              </div>
            </div>
          </div>

          {/* ================================================================== */}
          {/* SECTION 6: LAB REPORT */}
          {/* ================================================================== */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem', border: '1px solid rgba(231, 222, 213, 0.65)', padding: '1.25rem', borderRadius: '14px', backgroundColor: 'var(--admin-surface-elevated)' }}>
            <h3 style={{ fontSize: '0.92rem', color: '#C68A3A', fontWeight: '850', margin: 0, textTransform: 'uppercase', letterSpacing: '0.06em', borderBottom: '1px solid rgba(231, 222, 213, 0.65)', paddingBottom: '0.4rem' }}>
              6. Lab Report
            </h3>
            <p style={{ margin: 0, fontSize: '0.74rem', color: '#665A52' }}>
              Upload official laboratory analysis reports (PDF or image). Every report added here is shown on this product's page, in this order.
            </p>

            {(formData.labReports || []).map((report, idx) => {
              const updateReport = (patch) => setFormData((prev) => ({
                ...prev,
                labReports: prev.labReports.map((r, i) => (i === idx ? { ...r, ...patch } : r)),
              }));
              return (
                <div key={idx} style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem', padding: '0.85rem', border: '1px solid rgba(231, 222, 213, 0.65)', borderRadius: '10px' }}>
                  <div style={{ fontSize: '0.74rem', fontWeight: '800', color: '#665A52', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                    Report {idx + 1}
                  </div>
                  <input
                    type="text"
                    value={report.title || ''}
                    onChange={(e) => updateReport({ title: e.target.value })}
                    placeholder="Report title (optional), e.g. Nutrition Analysis — Batch 12"
                    className="admin-input"
                  />
                  <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', flexWrap: 'wrap' }}>
                    <input
                      type="text"
                      value={report.url || ''}
                      onChange={(e) => updateReport({ url: e.target.value })}
                      placeholder="Enter lab report URL or upload file..."
                      className="admin-input"
                      style={{ flex: 1, minWidth: '220px' }}
                    />

                    <label
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '0.35rem',
                        padding: '0.6rem 1rem',
                        backgroundColor: '#C68A3A',
                        color: '#ffffff',
                        borderRadius: '8px',
                        fontSize: '0.78rem',
                        fontWeight: '700',
                        cursor: uploadingReport ? 'not-allowed' : 'pointer',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      <Upload size={14} />
                      <span>{uploadingReport ? 'Uploading...' : (report.url ? 'Replace Report' : 'Upload Lab Report')}</span>
                      <input
                        type="file"
                        accept="application/pdf,image/*"
                        onChange={(e) => handleFileUpload(e, 'labReportUrl', idx)}
                        style={{ display: 'none' }}
                        disabled={uploadingReport}
                      />
                    </label>

                    {report.url && (
                      <a
                        href={report.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="admin-btn-secondary"
                        style={{ padding: '0.6rem 0.95rem', fontSize: '0.78rem', textDecoration: 'none', display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}
                      >
                        <FileText size={13} /> View
                      </a>
                    )}
                    <button
                      type="button"
                      onClick={() => setFormData((prev) => ({ ...prev, labReports: prev.labReports.filter((_, i) => i !== idx) }))}
                      style={{
                        padding: '0.6rem 0.85rem',
                        backgroundColor: '#FEECEC',
                        color: '#C62828',
                        border: '1px solid #C62828',
                        borderRadius: '8px',
                        fontSize: '0.78rem',
                        fontWeight: '700',
                        cursor: 'pointer',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '0.35rem'
                      }}
                    >
                      <Trash2 size={13} />
                      <span>Remove</span>
                    </button>
                  </div>
                </div>
              );
            })}

            <button
              type="button"
              onClick={() => setFormData((prev) => ({ ...prev, labReports: [...(prev.labReports || []), { title: '', url: '' }] }))}
              className="admin-btn-secondary"
              style={{ alignSelf: 'flex-start', padding: '0.6rem 1rem', fontSize: '0.78rem', display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}
            >
              <Plus size={14} />
              <span>{(formData.labReports || []).length > 0 ? 'Add Another Lab Report' : 'Add Lab Report'}</span>
            </button>
          </div>

          {/* ================================================================== */}
          {/* SECTION 7: PRICING & VARIANTS */}
          {/* ================================================================== */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
            <h3 style={{ fontSize: '0.92rem', color: '#C68A3A', fontWeight: '850', margin: 0, textTransform: 'uppercase', letterSpacing: '0.06em', borderBottom: '1px solid rgba(231, 222, 213, 0.65)', paddingBottom: '0.4rem' }}>
              7. Pricing, Availability &amp; Pack Variants
            </h3>

            {/* Pricing Controls Box */}
            <div style={{ backgroundColor: 'var(--admin-surface-elevated)', padding: '1.25rem', borderRadius: '12px', border: '1px solid rgba(231, 222, 213, 0.65)', display: 'flex', flexDirection: 'column', gap: '1rem' }}>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: '1rem' }}>
                <div>
                  <label style={{ fontSize: '0.72rem', fontWeight: '800', color: '#4A3B2E', display: 'block', marginBottom: '0.45rem', textTransform: 'uppercase' }}>
                    Original Price / MRP (₹)
                  </label>
                  <input
                    type="number"
                    value={formData.originalPrice}
                    onChange={(e) => handleOriginalPriceChange(e.target.value)}
                    placeholder="e.g. 290"
                    className="admin-input"
                  />
                </div>

                <div style={{ minWidth: '165px' }}>
                  <label style={{ fontSize: '0.72rem', fontWeight: '800', color: '#4A3B2E', display: 'block', marginBottom: '0.45rem', textTransform: 'uppercase' }}>
                    Discount Type
                  </label>
                  <select
                    value={formData.discountType}
                    onChange={(e) => handleDiscountTypeChange(e.target.value)}
                    className="admin-input"
                    style={{ height: '38px', minWidth: '165px', width: '100%', fontSize: '0.85rem', padding: '0.35rem 2rem 0.35rem 0.75rem', lineHeight: '1.4' }}
                  >
                    <option value="none">No Discount</option>
                    <option value="percentage">Percentage (%)</option>
                    <option value="fixed">Fixed Flat (₹)</option>
                  </select>
                </div>

                <div>
                  <label style={{ fontSize: '0.72rem', fontWeight: '800', color: '#4A3B2E', display: 'block', marginBottom: '0.45rem', textTransform: 'uppercase' }}>
                    Discount Value
                  </label>
                  <input
                    type="number"
                    value={formData.discountValue}
                    onChange={(e) => handleDiscountValueChange(e.target.value)}
                    placeholder="0"
                    className="admin-input"
                    disabled={formData.discountType === 'none'}
                  />
                </div>

                <div>
                  <label style={{ fontSize: '0.72rem', fontWeight: '800', color: '#2F6B3A', display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.45rem', textTransform: 'uppercase' }}>
                    <span>Base Price / Selling Price (₹)</span>
                    <span style={{ fontSize: '0.62rem', backgroundColor: '#E3EEDC', color: '#2F6B3A', padding: '0.15rem 0.4rem', borderRadius: '4px', fontWeight: '800' }}>AUTO-CALCULATED</span>
                  </label>
                  <input
                    type="number"
                    value={formData.price}
                    readOnly
                    placeholder="Auto-calculated"
                    className="admin-input"
                    style={{ backgroundColor: 'rgba(231, 222, 213, 0.4)', cursor: 'not-allowed', fontWeight: '850', color: '#2F6B3A' }}
                  />
                </div>
              </div>
            </div>

            {/* Pieces, Net Weight, Shipping Weight & SKU */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '1.25rem' }}>
              <div>
                <label style={{ fontSize: '0.74rem', fontWeight: '800', color: '#4A3B2E', display: 'block', marginBottom: '0.45rem', textTransform: 'uppercase' }}>
                  Pieces / Pack Count
                </label>
                <input
                  type="text"
                  value={formData.pieces}
                  onChange={(e) => setFormData({ ...formData, pieces: e.target.value })}
                  placeholder="e.g. 6 Pieces"
                  className="admin-input"
                />
              </div>

              <div>
                <label style={{ fontSize: '0.74rem', fontWeight: '800', color: '#4A3B2E', display: 'block', marginBottom: '0.45rem', textTransform: 'uppercase' }}>
                  Net Weight
                </label>
                <input
                  type="text"
                  value={formData.netWeight}
                  onChange={(e) => setFormData({ ...formData, netWeight: e.target.value })}
                  placeholder="e.g. 150g or 45g"
                  className="admin-input"
                />
                <span style={{ fontSize: '0.68rem', color: '#665A52', marginTop: '0.25rem', display: 'block' }}>
                  Shown to customer on product page.
                </span>
              </div>

              <div>
                <label style={{ fontSize: '0.74rem', fontWeight: '800', color: '#4A3B2E', display: 'block', marginBottom: '0.45rem', textTransform: 'uppercase' }}>
                  Shipping Weight (g)
                </label>
                <input
                  type="number"
                  min="0"
                  step="any"
                  value={formData.shippingWeight}
                  onChange={(e) => setFormData({ ...formData, shippingWeight: e.target.value })}
                  placeholder="e.g. 150"
                  className="admin-input"
                />
                <span style={{ fontSize: '0.68rem', color: '#665A52', marginTop: '0.25rem', display: 'block' }}>
                  Used by Shiprath for non-variant products.
                </span>
              </div>

              <div>
                <label style={{ fontSize: '0.74rem', fontWeight: '800', color: '#4A3B2E', display: 'block', marginBottom: '0.45rem', textTransform: 'uppercase' }}>
                  SKU Code
                </label>
                <input
                  type="text"
                  value={formData.sku}
                  onChange={(e) => setFormData({ ...formData, sku: e.target.value })}
                  placeholder="MLS-PRD-001"
                  className="admin-input"
                />
              </div>
            </div>

            {/* Pack Variants List */}
            <div style={{ border: '1px solid rgba(231, 222, 213, 0.65)', padding: '1.25rem', borderRadius: '12px', backgroundColor: 'var(--admin-surface-elevated)' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1rem', flexWrap: 'wrap', gap: '0.5rem' }}>
                <div>
                  <h4 style={{ fontSize: '0.92rem', color: '#21150F', fontWeight: '800', margin: 0 }}>Pack Weight Variants</h4>
                  <p style={{ fontSize: '0.74rem', color: '#665A52', margin: '0.15rem 0 0 0' }}>Configure individual variant pricing, discounts, availability, and shipping weight.</p>
                  <span style={{ fontSize: '0.7rem', color: '#8C5E38', fontStyle: 'italic', display: 'flex', alignItems: 'center', gap: '0.3rem', marginTop: '0.25rem' }}>
                    <GripVertical size={12} /> Drag variant cards using the grip handle to rearrange shop display order
                  </span>
                </div>
                <button type="button" onClick={addVariant} className="admin-btn-secondary" style={{ padding: '0.45rem 0.85rem', fontSize: '0.78rem' }}>
                  <Plus size={14} /> Add Variant Option
                </button>
              </div>

              {formData.isAvailable === false && (
                <div style={{ fontSize: '0.76rem', fontWeight: '700', color: '#991B1B', background: '#FEE2E2', border: '1px solid #FCA5A5', borderRadius: '8px', padding: '0.55rem 0.85rem', marginBottom: '0.75rem' }}>
                  Main product is currently marked <strong>Unavailable</strong>. Customers cannot purchase any variant until the main product is set to Available again (each variant&apos;s own saved toggle below is preserved).
                </div>
              )}

              {(!formData.variants || formData.variants.length === 0) && (
                <div style={{ fontSize: '0.76rem', fontWeight: '700', color: '#B45309', background: 'rgba(234,179,8,0.1)', border: '1px solid rgba(234,179,8,0.35)', borderRadius: '8px', padding: '0.5rem 0.75rem' }}>
                  This product has no variants, so it will be saved but stay hidden from the shop. Add at least one variant (pack size, weight in grams, price) to show it.
                </div>
              )}
              {formData.variants && formData.variants.length > 0 ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
                  {formData.variants.map((v, index) => {
                    const isDragging = draggedVariantIdx === index;
                    const isDropTarget = dropTargetVariantIdx === index && !isDragging;
                    return (
                      <div
                        key={v.id || index}
                        draggable
                        onDragStart={(e) => handleVariantDragStart(e, index)}
                        onDragOver={(e) => handleVariantDragOver(e, index)}
                        onDrop={(e) => handleVariantDrop(e, index)}
                        onDragEnd={handleVariantDragEnd}
                        style={{
                          padding: '1rem',
                          borderRadius: '12px',
                          backgroundColor: isDropTarget
                            ? 'rgba(47, 107, 58, 0.08)'
                            : isDragging
                            ? 'rgba(198, 138, 58, 0.08)'
                            : 'var(--admin-surface-card)',
                          border: isDropTarget
                            ? '2px solid #2F6B3A'
                            : isDragging
                            ? '1.5px dashed #C68A3A'
                            : '1px solid rgba(231, 222, 213, 0.75)',
                          boxShadow: isDropTarget ? '0 0 12px rgba(47, 107, 58, 0.2)' : '0 2px 6px rgba(0,0,0,0.02)',
                          opacity: isDragging ? 0.5 : 1,
                          transform: isDragging ? 'scale(0.98)' : isDropTarget ? 'scale(1.01)' : 'none',
                          transition: 'transform 0.15s ease, background-color 0.15s ease, border 0.15s ease',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: '0.75rem',
                        }}
                      >
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: '1px dashed rgba(231, 222, 213, 0.8)', paddingBottom: '0.4rem' }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '0.55rem' }}>
                            <div
                              style={{
                                cursor: isDragging ? 'grabbing' : 'grab',
                                display: 'flex',
                                alignItems: 'center',
                                color: '#8C5E38',
                                padding: '2px',
                              }}
                              title="Click and drag to reorder variant"
                            >
                              <GripVertical size={16} />
                            </div>
                            <span
                              style={{
                                fontSize: '0.72rem',
                                fontWeight: '800',
                                backgroundColor: isDropTarget ? '#2F6B3A' : '#8C5E38',
                                color: '#FFFFFF',
                                padding: '2px 7px',
                                borderRadius: '999px',
                                letterSpacing: '0.04em',
                              }}
                            >
                              #{index + 1}
                            </span>
                            <span style={{ fontSize: '0.82rem', fontWeight: '800', color: '#21150F' }}>
                              {v.name || `Variant ${index + 1}`} {v.weight ? `(${v.weight})` : ''} {v.price ? `— ₹${v.price}` : ''}
                            </span>
                            <span
                              style={{
                                fontSize: '0.66rem',
                                fontWeight: '800',
                                padding: '2px 8px',
                                borderRadius: '999px',
                                backgroundColor: (formData.isAvailable === false || v.isAvailable === false) ? '#FEE2E2' : '#E3EEDC',
                                color: (formData.isAvailable === false || v.isAvailable === false) ? '#991B1B' : '#166534',
                                border: (formData.isAvailable === false || v.isAvailable === false) ? '1px solid #FCA5A5' : '1px solid #86EFAC',
                              }}
                            >
                              {v.isAvailable === false
                                ? 'Unavailable'
                                : (formData.isAvailable === false ? 'Paused by Product' : 'Available')}
                            </span>
                          </div>
                          <button
                            type="button"
                            onClick={() => removeVariant(index)}
                            className="admin-icon-btn"
                            style={{ color: '#C62828', height: '30px', width: '30px', display: 'flex', alignItems: 'center', justifyContent: 'center' }}
                            title="Remove Variant"
                          >
                            <Trash2 size={15} />
                          </button>
                        </div>

                      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: '0.75rem', alignItems: 'end' }}>
                        {/* 1. Variant Name */}
                        <div>
                          <label style={{ fontSize: '0.68rem', fontWeight: '800', color: '#4A3B2E', display: 'block', marginBottom: '0.35rem', textTransform: 'uppercase' }}>Variant Name</label>
                          <input
                            type="text"
                            value={v.name || ''}
                            onChange={(e) => handleVariantChange(index, 'name', e.target.value)}
                            placeholder="e.g. Regular Pack"
                            className="admin-input"
                            style={{ height: '38px', fontSize: '0.82rem', padding: '0.35rem 0.65rem', lineHeight: '1.4' }}
                          />
                        </div>

                        {/* 2. Product Weight */}
                        <div>
                          <label style={{ fontSize: '0.68rem', fontWeight: '800', color: '#4A3B2E', display: 'block', marginBottom: '0.35rem', textTransform: 'uppercase' }}>Net Weight</label>
                          <input
                            type="text"
                            value={v.weight || ''}
                            onChange={(e) => handleVariantChange(index, 'weight', e.target.value)}
                            placeholder="e.g. 100g"
                            className="admin-input"
                            style={{ height: '38px', fontSize: '0.82rem', padding: '0.35rem 0.65rem', lineHeight: '1.4' }}
                          />
                        </div>

                        {/* 3. Original Price / MRP (₹) */}
                        <div>
                          <label style={{ fontSize: '0.68rem', fontWeight: '800', color: '#4A3B2E', display: 'block', marginBottom: '0.35rem', textTransform: 'uppercase' }}>MRP / Orig Price (₹)</label>
                          <input
                            type="number"
                            min="0"
                            step="any"
                            value={v.originalPrice !== undefined ? v.originalPrice : ''}
                            onChange={(e) => handleVariantChange(index, 'originalPrice', e.target.value)}
                            placeholder="e.g. 120"
                            className="admin-input"
                            style={{ height: '38px', fontSize: '0.82rem', padding: '0.35rem 0.65rem', lineHeight: '1.4' }}
                          />
                        </div>

                        {/* 4. Discount Type */}
                        <div style={{ minWidth: '160px' }}>
                          <label style={{ fontSize: '0.68rem', fontWeight: '800', color: '#4A3B2E', display: 'block', marginBottom: '0.35rem', textTransform: 'uppercase' }}>Discount Type</label>
                          <select
                            value={v.discountType || 'none'}
                            onChange={(e) => handleVariantChange(index, 'discountType', e.target.value)}
                            className="admin-input"
                            style={{ height: '38px', minWidth: '160px', width: '100%', fontSize: '0.82rem', padding: '0.35rem 2rem 0.35rem 0.75rem', lineHeight: '1.4' }}
                          >
                            <option value="none">No Discount</option>
                            <option value="percentage">Percentage (%)</option>
                            <option value="fixed">Fixed Flat (₹)</option>
                          </select>
                        </div>

                        {/* 5. Discount Value */}
                        <div>
                          <label style={{ fontSize: '0.68rem', fontWeight: '800', color: '#4A3B2E', display: 'block', marginBottom: '0.35rem', textTransform: 'uppercase' }}>Discount Value</label>
                          <input
                            type="number"
                            min="0"
                            step="any"
                            value={v.discountValue !== undefined ? v.discountValue : ''}
                            disabled={!v.discountType || v.discountType === 'none'}
                            onChange={(e) => handleVariantChange(index, 'discountValue', e.target.value)}
                            placeholder="0"
                            className="admin-input"
                            style={{ height: '38px', fontSize: '0.82rem', padding: '0.35rem 0.65rem', lineHeight: '1.4' }}
                          />
                        </div>

                        {/* 6. Automatically Calculated Selling Price (₹) */}
                        <div>
                          <label style={{ fontSize: '0.68rem', fontWeight: '800', color: '#2F6B3A', display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.35rem', textTransform: 'uppercase' }}>
                            <span>Selling Price (₹)</span>
                            <span style={{ fontSize: '0.58rem', backgroundColor: '#E3EEDC', color: '#2F6B3A', padding: '0.1rem 0.3rem', borderRadius: '3px', fontWeight: '800' }}>AUTO</span>
                          </label>
                          <input
                            type="number"
                            value={v.price !== undefined ? v.price : ''}
                            readOnly
                            placeholder="Auto"
                            className="admin-input"
                            style={{ height: '38px', fontSize: '0.82rem', padding: '0.35rem 0.65rem', lineHeight: '1.4', backgroundColor: 'rgba(231, 222, 213, 0.4)', fontWeight: '850', color: '#2F6B3A', cursor: 'not-allowed' }}
                          />
                        </div>

                        {/* 7. Variant Availability */}
                        <div>
                          <label style={{ fontSize: '0.68rem', fontWeight: '800', color: '#4A3B2E', display: 'block', marginBottom: '0.35rem', textTransform: 'uppercase' }}>Availability</label>
                          <button
                            type="button"
                            role="switch"
                            aria-checked={v.isAvailable !== false}
                            onClick={() => handleVariantChange(index, 'isAvailable', !(v.isAvailable !== false))}
                            style={{
                              height: '38px',
                              width: '100%',
                              display: 'inline-flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              gap: '0.45rem',
                              padding: '0.35rem 0.75rem',
                              borderRadius: '8px',
                              border: v.isAvailable !== false ? '1.5px solid #2F6B3A' : '1.5px solid #C62828',
                              backgroundColor: v.isAvailable !== false ? '#E3EEDC' : '#FEE2E2',
                              color: v.isAvailable !== false ? '#166534' : '#991B1B',
                              fontSize: '0.78rem',
                              fontWeight: '800',
                              cursor: 'pointer',
                              transition: 'all 0.15s ease',
                            }}
                          >
                            <span
                              style={{
                                width: '8px',
                                height: '8px',
                                borderRadius: '50%',
                                backgroundColor: v.isAvailable !== false ? '#16A34A' : '#DC2626',
                                display: 'inline-block',
                              }}
                            />
                            {v.isAvailable !== false ? 'Available' : 'Unavailable'}
                          </button>
                        </div>

                        {/* 8. Shipping Weight (g) */}
                        <div>
                          <label style={{ fontSize: '0.68rem', fontWeight: '800', color: '#4A3B2E', display: 'block', marginBottom: '0.35rem', textTransform: 'uppercase' }}>Shipping Wt (g)</label>
                          <input
                            type="number"
                            min="0"
                            step="any"
                            value={v.shippingWeight !== undefined ? v.shippingWeight : ''}
                            onChange={(e) => handleVariantChange(index, 'shippingWeight', e.target.value)}
                            placeholder="e.g. 150"
                            className="admin-input"
                            style={{ height: '38px', fontSize: '0.82rem', padding: '0.35rem 0.65rem', lineHeight: '1.4' }}
                          />
                        </div>

                        {/* 9. SKU Code */}
                        <div>
                          <label style={{ fontSize: '0.68rem', fontWeight: '800', color: '#4A3B2E', display: 'block', marginBottom: '0.35rem', textTransform: 'uppercase' }}>SKU Code</label>
                          <input
                            type="text"
                            value={v.sku || ''}
                            onChange={(e) => handleVariantChange(index, 'sku', e.target.value)}
                            placeholder="MLS-VAR-001"
                            className="admin-input"
                            style={{ height: '38px', fontSize: '0.82rem', padding: '0.35rem 0.65rem', lineHeight: '1.4' }}
                          />
                        </div>
                      </div>
                    </div>
                  );
                })}
                </div>
              ) : (
                <div style={{ fontSize: '0.78rem', color: '#665A52', fontStyle: 'italic', textAlign: 'center', padding: '1rem' }}>
                  No pack variants added. Product will use base price.
                </div>
              )}
            </div>
          </div>

          {/* ================================================================== */}
          {/* SECTION 8: PRODUCT BENEFITS */}
          {/* ================================================================== */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
            <h3 style={{ fontSize: '0.92rem', color: '#C68A3A', fontWeight: '850', margin: 0, textTransform: 'uppercase', letterSpacing: '0.06em', borderBottom: '1px solid rgba(231, 222, 213, 0.65)', paddingBottom: '0.4rem' }}>
              8. Product Benefits
            </h3>

            <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
              <input
                type="text"
                value={newBenefitInput}
                onChange={(e) => setNewBenefitInput(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addBenefit(); } }}
                placeholder="e.g. Low Glycemic Index"
                className="admin-input"
                style={{ flex: 1 }}
              />
              <button type="button" onClick={addBenefit} className="admin-btn-secondary" style={{ padding: '0.65rem 1rem', fontSize: '0.78rem' }}>
                <Plus size={14} /> Add Benefit
              </button>
            </div>

            {benefitsList.length > 0 && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.45rem' }}>
                {benefitsList.map((b, idx) => (
                  <span key={idx} style={{ backgroundColor: 'var(--admin-surface-elevated)', border: '1px solid rgba(231, 222, 213, 0.65)', color: '#21150F', fontSize: '0.78rem', fontWeight: '700', padding: '0.35rem 0.75rem', borderRadius: '8px', display: 'inline-flex', alignItems: 'center', gap: '0.4rem' }}>
                    ✓ {b}
                    <X size={13} color="#C62828" style={{ cursor: 'pointer' }} onClick={() => removeBenefit(idx)} />
                  </span>
                ))}
              </div>
            )}
          </div>

          {/* ================================================================== */}
          {/* SECTION 9: PRE-BOOKING CONFIGURATION */}
          {/* ================================================================== */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem', backgroundColor: 'var(--admin-surface-elevated)', padding: '1.25rem', borderRadius: '14px', border: '1.5px solid #C68A3A' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div>
                <h3 style={{ fontSize: '0.92rem', color: '#C68A3A', fontWeight: '850', margin: 0, textTransform: 'uppercase', letterSpacing: '0.06em' }}>
                  9. Pre-Booking Section Config ("What's Next")
                </h3>
                <p style={{ margin: '0.2rem 0 0 0', fontSize: '0.74rem', color: '#665A52' }}>
                  Attach this product to the "What's Next from MILASTY" section on the shop page with a future launch date.
                </p>
              </div>

              <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.5rem', cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={prebookingEnabled}
                  onChange={(e) => setPrebookingEnabled(e.target.checked)}
                  style={{ width: '18px', height: '18px', accentColor: '#C68A3A', cursor: 'pointer' }}
                />
                <span style={{ fontSize: '0.85rem', fontWeight: '800', color: '#21150F' }}>
                  {prebookingEnabled ? 'Pre-Booking Active' : 'Pre-Booking Disabled'}
                </span>
              </label>
            </div>

            {prebookingEnabled && (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '1rem', borderTop: '1px dashed rgba(231, 222, 213, 0.65)', paddingTop: '1rem' }}>
                <div>
                  <label style={{ fontSize: '0.74rem', fontWeight: '800', color: '#4A3B2E', display: 'block', marginBottom: '0.45rem', textTransform: 'uppercase' }}>
                    Launch Date *
                  </label>
                  <input
                    type="date"
                    required={prebookingEnabled}
                    value={prebookingLaunchDate}
                    onChange={(e) => setPrebookingLaunchDate(e.target.value)}
                    className="admin-input"
                  />
                  <span style={{ fontSize: '0.68rem', color: '#665A52', marginTop: '0.2rem', display: 'block' }}>
                    Future date = Product appears in "What's Next". Past date = moves to "All Bakes".
                  </span>
                </div>

                <div>
                  <label style={{ fontSize: '0.74rem', fontWeight: '800', color: '#4A3B2E', display: 'block', marginBottom: '0.45rem', textTransform: 'uppercase' }}>
                    Pre-Order Allowed
                  </label>
                  <select
                    value={preorderAllowed ? 'true' : 'false'}
                    onChange={(e) => setPreorderAllowed(e.target.value === 'true')}
                    className="admin-input"
                  >
                    <option value="true">YES (Customers can pre-book now)</option>
                    <option value="false">NO (Coming Soon preview only)</option>
                  </select>
                </div>
              </div>
            )}
          </div>

          {/* ================================================================== */}
          {/* SECTION 10: PRODUCT CUSTOMIZATION SETTINGS */}
          {/* ================================================================== */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem', backgroundColor: 'var(--admin-surface-elevated)', padding: '1.25rem', borderRadius: '14px', border: '1px solid rgba(231, 222, 213, 0.65)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div>
                <h3 style={{ fontSize: '0.92rem', color: '#C68A3A', fontWeight: '850', margin: 0, textTransform: 'uppercase', letterSpacing: '0.06em' }}>
                  10. Product Customization Settings
                </h3>
                <p style={{ margin: '0.2rem 0 0 0', fontSize: '0.74rem', color: '#665A52' }}>
                  Decide whether customers can add special instructions for this product (e.g. birthday notes, packing preferences).
                </p>
              </div>

              <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.5rem', cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={Boolean(formData.allow_customization)}
                  onChange={(e) => setFormData({ ...formData, allow_customization: e.target.checked })}
                  style={{ width: '18px', height: '18px', accentColor: '#C68A3A', cursor: 'pointer' }}
                />
                <span style={{ fontSize: '0.85rem', fontWeight: '800', color: '#21150F' }}>
                  {formData.allow_customization ? 'Customization Enabled' : 'Customization Disabled'}
                </span>
              </label>
            </div>

            {formData.allow_customization && (
              <div style={{ borderTop: '1px dashed rgba(231, 222, 213, 0.65)', paddingTop: '1rem' }}>
                <label style={{ fontSize: '0.74rem', fontWeight: '800', color: '#4A3B2E', display: 'block', marginBottom: '0.45rem', textTransform: 'uppercase' }}>
                  Customization Placeholder Text
                </label>
                <input
                  type="text"
                  value={formData.customization_placeholder || ''}
                  onChange={(e) => setFormData({ ...formData, customization_placeholder: e.target.value })}
                  placeholder="Example: Please write Happy Birthday Aanya."
                  className="admin-input"
                  style={{ width: '100%' }}
                />
                <span style={{ fontSize: '0.68rem', color: '#665A52', marginTop: '0.25rem', display: 'block' }}>
                  Optional placeholder shown inside the instruction text area on the product detail page.
                </span>
              </div>
            )}
          </div>

          {/* ================================================================== */}
          {/* SECTION 11: SEO & SEARCH ENGINE SETTINGS */}
          {/* ================================================================== */}
          {(() => {
            const rawTitle = (formData.meta_title || '').trim();
            const fallbackTitle = formData.title ? `${formData.title.trim()} | MILASTY` : 'MILASTY — Where Millets Meet Great Taste';
            const effectiveTitle = rawTitle || fallbackTitle;

            const rawDesc = (formData.meta_description || '').trim();
            const fallbackDesc = (formData.subtitle || formData.description || 'Tasty snacks that happen to be healthy. Millet-based cookies slow-baked in pure Desi Ghee & sweetened with unrefined Jaggery. Zero maida, palm oil, or preservatives.').replace(/<[^>]*>?/gm, '').trim();
            const effectiveDesc = rawDesc || fallbackDesc;

            const rawSlug = (formData.seo_slug || formData.slug || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)+/g, '');
            const fallbackSlug = (formData.title || 'product').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)+/g, '');
            const effectiveSlug = rawSlug || fallbackSlug;
            const liveProductUrl = `https://milasty.com/product/${effectiveSlug}`;

            const titleCharCount = (formData.meta_title || '').length;
            const descCharCount = (formData.meta_description || '').length;

            const handleSlugChange = (val) => {
              const cleaned = val.toLowerCase().replace(/[^a-z0-9-]/g, '-').replace(/-+/g, '-');
              setFormData((prev) => ({ ...prev, seo_slug: cleaned, slug: cleaned }));
            };

            const copyUrl = async () => {
              try {
                await navigator.clipboard.writeText(liveProductUrl);
                toast.success('Product URL copied to clipboard!');
              } catch (err) {
                toast.info(`URL: ${liveProductUrl}`);
              }
            };

            return (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem', backgroundColor: 'var(--admin-surface-elevated)', padding: '1.35rem', borderRadius: '14px', border: '1px solid rgba(231, 222, 213, 0.75)' }}>
                <div style={{ borderBottom: '1px solid rgba(231, 222, 213, 0.65)', paddingBottom: '0.65rem' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                    <Globe size={18} color="#C68A3A" />
                    <h3 style={{ fontSize: '0.95rem', color: '#C68A3A', fontWeight: '850', margin: 0, textTransform: 'uppercase', letterSpacing: '0.06em' }}>
                      11. SEO &amp; Search Engine Settings
                    </h3>
                  </div>
                  <p style={{ margin: '0.35rem 0 0 0', fontSize: '0.75rem', color: '#665A52' }}>
                    Configure how this product appears in Google Search, social shares (WhatsApp, Instagram), and manage its canonical URL slug.
                  </p>
                </div>

                {/* Google Search Live SERP Preview */}
                <div style={{ backgroundColor: '#FFFFFF', borderRadius: '12px', border: '1px solid #DFE1E5', padding: '1rem 1.15rem', boxShadow: '0 1px 6px rgba(32, 33, 36, 0.08)' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.55rem', borderBottom: '1px solid #F1F3F4', paddingBottom: '0.45rem' }}>
                    <span style={{ fontSize: '0.7rem', fontWeight: '800', color: '#5F6368', textTransform: 'uppercase', letterSpacing: '0.06em', display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
                      <Search size={12} color="#1A73E8" /> Google Search Result Preview
                    </span>
                    <span style={{ fontSize: '0.68rem', color: '#70757A', fontStyle: 'italic' }}>
                      Live simulation as seen by customers
                    </span>
                  </div>

                  {/* SERP Snippet */}
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.2rem', fontFamily: 'Arial, sans-serif' }}>
                    {/* URL Breadcrumb */}
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', fontSize: '0.78rem', color: '#202124', lineHeight: 1.3 }}>
                      <div style={{ width: '18px', height: '18px', borderRadius: '50%', backgroundColor: '#2F6B3A', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#FFF', fontSize: '0.62rem', fontWeight: '900' }}>
                        M
                      </div>
                      <div style={{ display: 'flex', flexDirection: 'column' }}>
                        <span style={{ fontSize: '0.72rem', color: '#202124', fontWeight: '600' }}>MILASTY Organic Bakery</span>
                        <span style={{ fontSize: '0.68rem', color: '#4D5156' }}>https://milasty.com › product › {effectiveSlug}</span>
                      </div>
                    </div>

                    {/* Title Link */}
                    <a
                      href="#"
                      onClick={(e) => e.preventDefault()}
                      style={{
                        color: '#1A0DAB',
                        fontSize: '1.05rem',
                        fontWeight: '500',
                        textDecoration: 'none',
                        margin: '0.25rem 0 0.15rem 0',
                        lineHeight: 1.3,
                        cursor: 'pointer',
                        wordBreak: 'break-word',
                      }}
                      onMouseEnter={(e) => (e.target.style.textDecoration = 'underline')}
                      onMouseLeave={(e) => (e.target.style.textDecoration = 'none')}
                    >
                      {effectiveTitle}
                    </a>

                    {/* Meta Description Snippet */}
                    <p style={{ margin: 0, fontSize: '0.82rem', color: '#4D5156', lineHeight: 1.45, wordBreak: 'break-word' }}>
                      {effectiveDesc.length > 165 ? `${effectiveDesc.slice(0, 162)}...` : effectiveDesc}
                    </p>
                  </div>
                </div>

                {/* Form Fields Grid */}
                <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
                  {/* Field A: SEO Meta Title */}
                  <div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.35rem' }}>
                      <label style={{ fontSize: '0.72rem', fontWeight: '800', color: '#4A3B2E', textTransform: 'uppercase' }}>
                        A. SEO Meta Title
                      </label>
                      <span
                        style={{
                          fontSize: '0.7rem',
                          fontWeight: '800',
                          color: titleCharCount === 0 ? '#8C5E38' : (titleCharCount >= 50 && titleCharCount <= 60 ? '#2F6B3A' : (titleCharCount > 60 ? '#C62828' : '#B45309')),
                        }}
                      >
                        {titleCharCount} / 60 characters {titleCharCount >= 50 && titleCharCount <= 60 ? '✓ (Optimal)' : (titleCharCount > 60 ? '⚠ Too long' : '(Recommended: 50–60)')}
                      </span>
                    </div>
                    <input
                      type="text"
                      value={formData.meta_title || ''}
                      onChange={(e) => setFormData({ ...formData, meta_title: e.target.value })}
                      placeholder={`e.g. ${formData.title ? `${formData.title} | Healthy Millet Snacks` : 'Choco Ragi Brownie | Healthy Millet Bakery'}`}
                      className="admin-input"
                      style={{ width: '100%', fontSize: '0.85rem' }}
                    />
                    <span style={{ fontSize: '0.68rem', color: '#665A52', marginTop: '0.25rem', display: 'block' }}>
                      Custom title shown on Google tabs &amp; search results. If left blank, automatically defaults to: <strong>{formData.title ? `${formData.title} | MILASTY` : 'Product Title | MILASTY'}</strong>.
                    </span>
                  </div>

                  {/* Field B: Meta Description */}
                  <div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.35rem' }}>
                      <label style={{ fontSize: '0.72rem', fontWeight: '800', color: '#4A3B2E', textTransform: 'uppercase' }}>
                        B. Meta Description
                      </label>
                      <span
                        style={{
                          fontSize: '0.7rem',
                          fontWeight: '800',
                          color: descCharCount === 0 ? '#8C5E38' : (descCharCount >= 140 && descCharCount <= 160 ? '#2F6B3A' : (descCharCount > 160 ? '#C62828' : '#B45309')),
                        }}
                      >
                        {descCharCount} / 160 characters {descCharCount >= 140 && descCharCount <= 160 ? '✓ (Optimal)' : (descCharCount > 160 ? '⚠ Too long' : '(Recommended: 140–160)')}
                      </span>
                    </div>
                    <textarea
                      rows={3}
                      value={formData.meta_description || ''}
                      onChange={(e) => setFormData({ ...formData, meta_description: e.target.value })}
                      placeholder="e.g. Wholesome millet cookies baked with pure Desi Ghee and organic jaggery. 100% natural, maida-free, and preservative-free. Order fresh online from MILASTY."
                      className="admin-input"
                      style={{ width: '100%', resize: 'vertical', fontSize: '0.82rem', lineHeight: '1.45' }}
                    />
                    <span style={{ fontSize: '0.68rem', color: '#665A52', marginTop: '0.25rem', display: 'block' }}>
                      Summarizes page content in search snippets. If left blank, falls back to the product subtitle or description.
                    </span>
                  </div>

                  {/* Two-Column Grid: Focus Keyword & URL Slug */}
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: '1rem' }}>
                    {/* Field C: Focus Keyword */}
                    <div>
                      <label style={{ fontSize: '0.72rem', fontWeight: '800', color: '#4A3B2E', display: 'block', marginBottom: '0.35rem', textTransform: 'uppercase' }}>
                        C. Focus Primary Keyword
                      </label>
                      <input
                        type="text"
                        value={formData.focus_keyword || ''}
                        onChange={(e) => setFormData({ ...formData, focus_keyword: e.target.value })}
                        placeholder="e.g. Ragi Brownies Online"
                        className="admin-input"
                        style={{ width: '100%', fontSize: '0.82rem' }}
                      />
                      <span style={{ fontSize: '0.68rem', color: '#665A52', marginTop: '0.25rem', display: 'block' }}>
                        The core search query you want this product to rank for.
                      </span>
                    </div>

                    {/* Field E: SEO URL / Slug */}
                    <div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.35rem' }}>
                        <label style={{ fontSize: '0.72rem', fontWeight: '800', color: '#4A3B2E', textTransform: 'uppercase', margin: 0 }}>
                          E. SEO URL Slug
                        </label>
                        <button
                          type="button"
                          onClick={copyUrl}
                          style={{
                            background: 'none',
                            border: 'none',
                            color: '#2F6B3A',
                            cursor: 'pointer',
                            fontSize: '0.7rem',
                            fontWeight: '800',
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '0.25rem',
                            padding: 0,
                          }}
                        >
                          <Copy size={11} /> Copy URL
                        </button>
                      </div>
                      <input
                        type="text"
                        value={formData.seo_slug !== undefined ? formData.seo_slug : (formData.slug || '')}
                        onChange={(e) => handleSlugChange(e.target.value)}
                        placeholder="e.g. choco-ragi-brownie"
                        className="admin-input"
                        style={{ width: '100%', fontSize: '0.82rem' }}
                      />
                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', marginTop: '0.3rem', fontSize: '0.7rem', color: '#2F6B3A', fontWeight: '600' }}>
                        <ExternalLink size={11} />
                        <span style={{ wordBreak: 'break-all' }}>{liveProductUrl}</span>
                      </div>
                      {isEdit && originalProductSlug && formData.seo_slug && formData.seo_slug !== originalProductSlug && (
                        <div style={{ marginTop: '0.4rem', padding: '0.45rem 0.65rem', backgroundColor: 'rgba(234, 179, 8, 0.12)', border: '1px solid rgba(234, 179, 8, 0.4)', borderRadius: '6px', fontSize: '0.68rem', color: '#854D0E', fontWeight: '600', lineHeight: 1.4 }}>
                          ⚠️ You are changing the product slug from <code>{originalProductSlug}</code> to <code>{formData.seo_slug}</code>. Old bookmarks or links pointing to the previous URL will change.
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Field D: Secondary Keywords Manager */}
                  <div style={{ borderTop: '1px dashed rgba(231, 222, 213, 0.65)', paddingTop: '0.85rem' }}>
                    <label style={{ fontSize: '0.72rem', fontWeight: '800', color: '#4A3B2E', display: 'block', marginBottom: '0.45rem', textTransform: 'uppercase' }}>
                      D. Secondary Keywords ({secondaryKeywordsList.length})
                    </label>

                    {/* Single Add */}
                    <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', marginBottom: '0.5rem' }}>
                      <input
                        type="text"
                        value={newSecondaryKeywordInput}
                        onChange={(e) => setNewSecondaryKeywordInput(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            addSingleSecondaryKeyword();
                          }
                        }}
                        placeholder="e.g. Eggless Ragi Brownies"
                        className="admin-input"
                        style={{ flex: 1, fontSize: '0.8rem' }}
                      />
                      <button
                        type="button"
                        onClick={addSingleSecondaryKeyword}
                        className="admin-btn-secondary"
                        style={{ padding: '0.55rem 0.95rem', fontSize: '0.78rem' }}
                      >
                        <Plus size={13} /> Add Keyword
                      </button>
                    </div>

                    {/* Bulk Add */}
                    <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', marginBottom: '0.65rem' }}>
                      <input
                        type="text"
                        value={bulkSecondaryKeywordsInput}
                        onChange={(e) => setBulkSecondaryKeywordsInput(e.target.value)}
                        placeholder="Or paste comma-separated keywords (e.g. Millet Brownies, Healthy Chocolate Brownies)..."
                        className="admin-input"
                        style={{ flex: 1, fontSize: '0.78rem' }}
                      />
                      <button
                        type="button"
                        onClick={handleBulkSecondaryKeywords}
                        className="admin-btn-secondary"
                        style={{ padding: '0.55rem 0.85rem', fontSize: '0.78rem' }}
                      >
                        Bulk Add
                      </button>
                    </div>

                    {/* Tags List */}
                    {secondaryKeywordsList.length > 0 ? (
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.45rem' }}>
                        {secondaryKeywordsList.map((kw, idx) => (
                          <span
                            key={idx}
                            style={{
                              padding: '0.3rem 0.7rem',
                              borderRadius: '7px',
                              backgroundColor: 'var(--admin-surface-card)',
                              border: '1px solid rgba(231, 222, 213, 0.75)',
                              color: '#21150F',
                              fontSize: '0.78rem',
                              fontWeight: '700',
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: '0.35rem',
                            }}
                          >
                            <span>#{kw}</span>
                            <X
                              size={12}
                              color="#C62828"
                              style={{ cursor: 'pointer' }}
                              onClick={() => removeSecondaryKeyword(idx)}
                              title="Remove keyword"
                            />
                          </span>
                        ))}
                      </div>
                    ) : (
                      <div style={{ fontSize: '0.74rem', color: '#665A52', fontStyle: 'italic' }}>
                        No secondary keywords added yet. Add variants like &quot;Eggless Millet Cookies&quot;, &quot;Desi Ghee Cookies Online&quot;.
                      </div>
                    )}
                  </div>

                  {/* Section 5: SEO Admin Guidance Box */}
                  <div style={{ backgroundColor: 'rgba(47, 107, 58, 0.06)', border: '1px solid rgba(47, 107, 58, 0.25)', borderRadius: '10px', padding: '0.85rem 1rem', display: 'flex', gap: '0.75rem', alignItems: 'flex-start' }}>
                    <HelpCircle size={18} color="#2F6B3A" style={{ flexShrink: 0, marginTop: '2px' }} />
                    <div style={{ fontSize: '0.74rem', color: '#274C37', lineHeight: 1.5 }}>
                      <strong style={{ display: 'block', marginBottom: '0.2rem', color: '#1B4D2E', fontSize: '0.78rem' }}>
                        SEO Content Strategy &amp; Compliance Guidelines:
                      </strong>
                      Focus on genuine product benefits: <em>organic millets, slow-baked in pure Desi Ghee, unrefined jaggery, maida-free, palm-oil-free</em>. Avoid making clinical or medical claims (e.g. &quot;cures diabetes&quot; or medicinal guarantees) to comply with search quality standards and food safety regulations.
                    </div>
                  </div>
                </div>
              </div>
            );
          })()}

          {/* Submit Button */}
          <button
            type="submit"
            disabled={loading || uploadingMain || uploadingSec || uploadingReport}
            className="admin-btn-primary"
            style={{
              width: '100%',
              height: '52px',
              justifyContent: 'center',
              marginTop: '1rem',
              fontSize: '0.95rem',
              textTransform: 'uppercase',
              letterSpacing: '0.06em'
            }}
          >
            <Save size={18} />
            <span>
              {loading
                ? (isEdit ? 'Updating Product Architecture...' : 'Creating Product...')
                : (isEdit ? 'Save Product Details' : 'Save & Publish Product')}
            </span>
          </button>
        </form>
      </div>
    </div>
  );
}

