'use strict';

/** القيم الافتراضية للإعدادات والباقات والمواد (تُزرع مرة واحدة عند أول تشغيل). */

const DEFAULT_SETTINGS = {
  site_name: 'خلك بيسك',
  site_tagline: 'منصة التحصيلي الذكية',
  hero_badge: 'منصة التحصيلي الذكية',
  hero_title: 'خلّك بيسك… وطريقك للـ 100% يبدأ من هنا',
  hero_subtitle:
    'ملخصات مركّزة، محاكيات اختبار واقعية، وملفات مراجعة جاهزة — كل ما تحتاجه للتحصيلي في منصة واحدة بتجربة سلسة.',
  about_title: 'منصة تعليمية تصنع الفرق في رحلتك للتحصيلي',
  about_text:
    'خلك بيسك منصة سعودية متخصصة في تبسيط مناهج التحصيلي. نجمع لك الشرح المختصر، التدريب العملي على نماذج الاختبار، والملفات المساندة في مكان واحد، مع لوحة تقدم شخصية تعرف منها أين وصلت وما الذي يحتاج مراجعة.',
  cta_title: 'جاهز تبدأ رحلتك نحو الدرجة الكاملة؟',
  cta_text: 'سجّل الآن مجاناً برقم جوالك السعودي أو بحساب تلجرام، وابدأ بأول درس ومحاكي اختبار خلال دقيقة.',
  support_telegram: '',
  payment_note: '',
  footer_about:
    'منصة تعليمية متخصصة في إعداد طلاب وطالبات المرحلة الثانوية لاختبار التحصيلي بالتلخيص البصري والتدريب التفاعلي.',
  reviews_title: 'ماذا يقول طلابنا؟',
  reviews_subtitle: 'تقييمات حقيقية من طلاب وطالبات استفادوا من المنصة.',
};

const DEFAULT_PLANS = [
  {
    code: 'free',
    name: 'الباقة المجانية',
    tagline: 'لتجربة أسلوب خلك بيسك',
    price: 0,
    period: '',
    is_featured: 0,
    badge: null,
    cta: 'ابدأ مجاناً',
    sort_order: 1,
    features: [
      { text: 'الدروس المجانية المختارة', included: true },
      { text: 'محاكيات الاختبار المتاحة', included: true },
      { text: 'الملفات المجانية', included: true },
      { text: 'كامل الدروس المدفوعة', included: false },
      { text: 'ملفات المراجعة الخاصة', included: false },
    ],
  },
  {
    code: 'foundation',
    name: 'باقة التأسيس',
    tagline: 'تأسيس قوي من الصفر في كل المواد',
    price: 149,
    period: 'ريال / للفصل كامل',
    is_featured: 0,
    badge: null,
    cta: 'اشترك في التأسيس',
    sort_order: 2,
    features: [
      { text: 'كامل دروس التأسيس', included: true },
      { text: 'محاكيات اختبار مع حل تفصيلي', included: true },
      { text: 'ملفات PDF قابلة للطباعة', included: true },
      { text: 'متابعة التقدم في حسابك', included: true },
      { text: 'بثوث مراجعة ليلة الاختبار', included: false },
    ],
  },
  {
    code: 'vip',
    name: 'الباقة الشاملة VIP',
    tagline: 'تأسيس + محاكيات + ملفات + مراجعة نهائية',
    price: 249,
    period: 'ريال / للفصل كامل',
    is_featured: 1,
    badge: 'الأكثر طلباً',
    cta: 'اشترك الآن في VIP',
    sort_order: 3,
    features: [
      { text: 'كامل الدروس لجميع المواد', included: true },
      { text: 'جميع محاكيات الاختبار', included: true },
      { text: 'جميع الملفات والملخصات', included: true },
      { text: 'بثوث مراجعة ليلة الاختبار', included: true },
      { text: 'دعم مباشر على مدار الفصل', included: true },
    ],
  },
];

const DEFAULT_SUBJECTS = [
  { title: 'الرياضيات', description: 'التبرير والبرهان، الدوال، الهندسة التحليلية، والاحتمالات.', icon: 'sqrt', color: '#0E4C5E' },
  { title: 'الفيزياء', description: 'الحركة والقوى، الكهرباء والمغناطيسية، والفيزياء الحديثة.', icon: 'atom', color: '#1B6A82' },
  { title: 'الكيمياء', description: 'الجدول الدوري، الروابط، الأحماض والقواعد، والكيمياء العضوية.', icon: 'flask', color: '#B07A1E' },
  { title: 'الأحياء', description: 'الخلية والأنسجة، الوراثة، التصنيف، والجهاز العصبي.', icon: 'dna', color: '#2E7D5B' },
];

module.exports = { DEFAULT_SETTINGS, DEFAULT_PLANS, DEFAULT_SUBJECTS };
