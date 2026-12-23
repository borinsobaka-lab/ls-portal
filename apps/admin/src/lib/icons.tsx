/**
 * Иконки Hugeicons под именами lucide-react.
 *
 * Alias в vite.config превращает каждый `from "lucide-react"` в этот файл,
 * поэтому имена в компонентах менять не пришлось — включая вендоренные
 * components/ui/*, которые лучше держать близко к upstream shadcn.
 *
 * Hugeicons именует иконки по-своему (Search01Icon, Delete02Icon), но заодно
 * отдаёт псевдонимы под именами lucide — по ним и импортируем. Часть
 * псевдонимов оказались неточными (AlertTriangle рисовался кружком,
 * RefreshCwOff не отличался от RefreshCw, Send был конвертом) — для них
 * иконка выбрана вручную, см. MANUAL в scripts/gen-icons.ts.
 *
 * Импортируем поимённо, а не через `import * as`: иначе в бандл уезжает весь
 * пакет — на Solar так и вышло, лишние 482 kB.
 *
 * Файл сгенерирован scripts/gen-icons.ts; добавляя иконку, дописывай импорт и export парой.
 */
import { forwardRef, type SVGProps } from "react";
import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react";
import {
  AlertCircle as AlertCircleArt,
  Alert02Icon as AlertTriangleArt,
  AlignLeft as AlignLeftArt,
  Apple as AppleArt,
  Archive as ArchiveArt,
  ArchiveRestore as ArchiveRestoreArt,
  ArrowDown as ArrowDownArt,
  ArrowLeft as ArrowLeftArt,
  ArrowLeftRight as ArrowLeftRightArt,
  ArrowRight as ArrowRightArt,
  ArrowUp as ArrowUpArt,
  ArrowUpDown as ArrowUpDownArt,
  ArrowUpRight as ArrowUpRightArt,
  AtSign as AtSignArt,
  BanIcon as BanArt,
  Banknote as BanknoteArt,
  BarChart as BarChart3Art,
  Bell as BellArt,
  BellOff as BellOffArt,
  Bold as BoldArt,
  Bookmark as BookmarkArt,
  Briefcase as BriefcaseArt,
  Bug as BugArt,
  Building2 as Building2Art,
  Cake as CakeArt,
  CalendarClock as CalendarClockArt,
  CalendarDays as CalendarDaysArt,
  CalendarIcon as CalendarIconArt,
  CalendarOff as CalendarOffArt,
  CalendarSearch as CalendarSearchArt,
  CatIcon as CatArt,
  ChartAreaIcon as ChartAreaArt,
  ChartColumnIcon as ChartColumnArt,
  ChartLineIcon as ChartLineArt,
  Check as CheckArt,
  CheckCheck as CheckCheckArt,
  CheckCircle as CheckCircle2Art,
  CheckIcon as CheckIconArt,
  CheckSquare as CheckSquareArt,
  ChevronDown as ChevronDownArt,
  ChevronDownIcon as ChevronDownIconArt,
  ChevronLeft as ChevronLeftArt,
  ChevronLeftIcon as ChevronLeftIconArt,
  ChevronRight as ChevronRightArt,
  ChevronRightIcon as ChevronRightIconArt,
  ChevronUp as ChevronUpArt,
  ChevronUpIcon as ChevronUpIconArt,
  ChevronsLeft as ChevronsLeftArt,
  ChevronsRight as ChevronsRightArt,
  Circle as CircleArt,
  Clapperboard as ClapperboardArt,
  ClipboardList as ClipboardListArt,
  Clock as ClockArt,
  CloudOff as CloudOffArt,
  Code as CodeArt,
  Columns2 as Columns2Art,
  Columns3 as Columns3Art,
  Copy as CopyArt,
  CornerLeftUp as CornerLeftUpArt,
  CreditCard as CreditCardArt,
  Database as DatabaseArt,
  Download as DownloadArt,
  Dumbbell as DumbbellArt,
  Ellipsis as EllipsisArt,
  Eraser as EraserArt,
  ExternalLink as ExternalLinkArt,
  Eye as EyeArt,
  EyeOff as EyeOffArt,
  FileDown as FileDownArt,
  FilePlus as FilePlusArt,
  FileSpreadsheetIcon as FileSpreadsheetArt,
  FileText as FileTextArt,
  FileUp as FileUpArt,
  Flag as FlagArt,
  FlaskConical as FlaskConicalArt,
  FolderTransferIcon as FolderInputArt,
  FolderOpen as FolderOpenArt,
  FolderPlus as FolderPlusArt,
  Forward as ForwardArt,
  Frown as FrownArt,
  Globe as GlobeArt,
  GraduationCap as GraduationCapArt,
  DragDropVerticalIcon as GripVerticalArt,
  Hand as HandArt,
  Hash as HashArt,
  Heading2 as Heading2Art,
  FavouriteIcon as HeartArt,
  HelpCircleIcon as HelpCircleArt,
  History as HistoryArt,
  Hourglass as HourglassArt,
  ImageIcon as ImageIconArt,
  ImagePlus as ImagePlusArt,
  Images as ImagesArt,
  Info as InfoArt,
  Italic as ItalicArt,
  KeyRound as KeyRoundArt,
  LayoutTemplate as LayoutTemplateArt,
  Lightbulb as LightbulbArt,
  Link as LinkArt,
  Link2 as Link2Art,
  List as ListArt,
  ListChecks as ListChecksArt,
  ListOrdered as ListOrderedArt,
  ListTodo as ListTodoArt,
  LoaderCircle as Loader2Art,
  Lock as LockArt,
  LockKeyhole as LockKeyholeArt,
  LockOpen as LockOpenArt,
  LogIn as LogInArt,
  LogOut as LogOutArt,
  Mail as MailArt,
  MapPin as MapPinArt,
  ArrowExpandIcon as MaximizeArt,
  Megaphone as MegaphoneArt,
  Meh as MehArt,
  MessageCircle as MessageCircleArt,
  MessageCirclePlus as MessageCirclePlusArt,
  MessageSquare as MessageSquareArt,
  MessageSquarePlus as MessageSquarePlusArt,
  MessageSquareText as MessageSquareTextArt,
  MessagesSquare as MessagesSquareArt,
  Mic as MicArt,
  ArrowShrinkIcon as MinimizeArt,
  Minus as MinusArt,
  MonitorPlay as MonitorPlayArt,
  MoreHorizontal as MoreHorizontalArt,
  Music as MusicArt,
  Network as NetworkArt,
  PanelLeft as PanelLeftArt,
  PanelRightClose as PanelRightCloseArt,
  PanelRightOpen as PanelRightOpenArt,
  Paperclip as PaperclipArt,
  Pause as PauseArt,
  PencilEdit02Icon as PencilArt,
  Phone as PhoneArt,
  PhoneCall as PhoneCallArt,
  PhoneOff as PhoneOffArt,
  Pin as PinArt,
  PinOff as PinOffArt,
  Plane as PlaneArt,
  Play as PlayArt,
  Plus as PlusArt,
  QrCode as QrCodeArt,
  Quote as QuoteArt,
  Receipt as ReceiptArt,
  RefreshCw as RefreshCwArt,
  Repeat as RepeatArt,
  Reply as ReplyArt,
  RotateCcw as RotateCcwArt,
  RotateCw as RotateCwArt,
  Ruler as RulerArt,
  Save as SaveArt,
  Search as SearchArt,
  SentIcon as SendArt,
  Settings as SettingsArt,
  Settings2 as Settings2Art,
  Shapes as ShapesArt,
  Share as ShareArt,
  Shield as ShieldArt,
  ShieldCheck as ShieldCheckArt,
  ShoppingBag as ShoppingBagArt,
  SlidersHorizontal as SlidersHorizontalArt,
  Smartphone as SmartphoneArt,
  Smile as SmileArt,
  Square as SquareArt,
  Star as StarArt,
  Strikethrough as StrikethroughArt,
  Sun as SunArt,
  Tag as TagArt,
  Ticket as TicketArt,
  Trash2 as Trash2Art,
  TrendingDown as TrendingDownArt,
  TrendingUp as TrendingUpArt,
  Type as TypeArt,
  Underline as UnderlineArt,
  Undo2 as Undo2Art,
  Unlink as UnlinkArt,
  Upload as UploadArt,
  User as UserArt,
  UserArrowLeftRightIcon as UserArrowLeftRightArt,
  UserMinus as UserMinusArt,
  UserEdit01Icon as UserPenArt,
  UserPlus as UserPlusArt,
  UserRound as UserRoundArt,
  Users as UsersArt,
  Video as VideoArt,
  VkIcon as VkArt,
  Volume2 as Volume2Art,
  Wallet as WalletArt,
  WifiOff as WifiOffArt,
  Wrench as WrenchArt,
  X as XArt,
  XCircle as XCircleArt,
} from "@hugeicons/core-free-icons";

type LucideProps = SVGProps<SVGSVGElement> & {
  size?: number | string;
  color?: string;
  strokeWidth?: number;
  absoluteStrokeWidth?: boolean;
};

/** Обёртка, принимающая пропсы в стиле lucide (size / color / strokeWidth). */
function icon(art: IconSvgElement, displayName: string) {
  const Comp = forwardRef<SVGSVGElement, LucideProps>(function Comp(props, ref) {
    return <HugeiconsIcon ref={ref} icon={art} {...props} />;
  });
  Comp.displayName = displayName;
  return Comp;
}

export const AlertCircle = icon(AlertCircleArt, "AlertCircle");
export const AlertTriangle = icon(AlertTriangleArt, "AlertTriangle");
export const AlignLeft = icon(AlignLeftArt, "AlignLeft");
export const Apple = icon(AppleArt, "Apple");
export const Archive = icon(ArchiveArt, "Archive");
export const ArchiveRestore = icon(ArchiveRestoreArt, "ArchiveRestore");
export const ArrowDown = icon(ArrowDownArt, "ArrowDown");
export const ArrowLeft = icon(ArrowLeftArt, "ArrowLeft");
export const ArrowLeftRight = icon(ArrowLeftRightArt, "ArrowLeftRight");
export const ArrowRight = icon(ArrowRightArt, "ArrowRight");
export const ArrowUp = icon(ArrowUpArt, "ArrowUp");
export const ArrowUpDown = icon(ArrowUpDownArt, "ArrowUpDown");
export const ArrowUpRight = icon(ArrowUpRightArt, "ArrowUpRight");
export const AtSign = icon(AtSignArt, "AtSign");
export const Ban = icon(BanArt, "Ban");
export const Banknote = icon(BanknoteArt, "Banknote");
export const BarChart3 = icon(BarChart3Art, "BarChart3");
export const Bell = icon(BellArt, "Bell");
export const BellOff = icon(BellOffArt, "BellOff");
export const Bold = icon(BoldArt, "Bold");
export const Bookmark = icon(BookmarkArt, "Bookmark");
export const Briefcase = icon(BriefcaseArt, "Briefcase");
export const Bug = icon(BugArt, "Bug");
export const Building2 = icon(Building2Art, "Building2");
export const Cake = icon(CakeArt, "Cake");
export const CalendarClock = icon(CalendarClockArt, "CalendarClock");
export const CalendarDays = icon(CalendarDaysArt, "CalendarDays");
export const CalendarIcon = icon(CalendarIconArt, "CalendarIcon");
export const CalendarOff = icon(CalendarOffArt, "CalendarOff");
export const CalendarSearch = icon(CalendarSearchArt, "CalendarSearch");
export const Cat = icon(CatArt, "Cat");
export const ChartArea = icon(ChartAreaArt, "ChartArea");
export const ChartColumn = icon(ChartColumnArt, "ChartColumn");
export const ChartLine = icon(ChartLineArt, "ChartLine");
export const Check = icon(CheckArt, "Check");
export const CheckCheck = icon(CheckCheckArt, "CheckCheck");
export const CheckCircle2 = icon(CheckCircle2Art, "CheckCircle2");
export const CheckIcon = icon(CheckIconArt, "CheckIcon");
export const CheckSquare = icon(CheckSquareArt, "CheckSquare");
export const ChevronDown = icon(ChevronDownArt, "ChevronDown");
export const ChevronDownIcon = icon(ChevronDownIconArt, "ChevronDownIcon");
export const ChevronLeft = icon(ChevronLeftArt, "ChevronLeft");
export const ChevronLeftIcon = icon(ChevronLeftIconArt, "ChevronLeftIcon");
export const ChevronRight = icon(ChevronRightArt, "ChevronRight");
export const ChevronRightIcon = icon(ChevronRightIconArt, "ChevronRightIcon");
export const ChevronUp = icon(ChevronUpArt, "ChevronUp");
export const ChevronUpIcon = icon(ChevronUpIconArt, "ChevronUpIcon");
export const ChevronsLeft = icon(ChevronsLeftArt, "ChevronsLeft");
export const ChevronsRight = icon(ChevronsRightArt, "ChevronsRight");
export const Circle = icon(CircleArt, "Circle");
export const Clapperboard = icon(ClapperboardArt, "Clapperboard");
export const ClipboardList = icon(ClipboardListArt, "ClipboardList");
export const Clock = icon(ClockArt, "Clock");
export const CloudOff = icon(CloudOffArt, "CloudOff");
export const Code = icon(CodeArt, "Code");
export const Columns2 = icon(Columns2Art, "Columns2");
export const Columns3 = icon(Columns3Art, "Columns3");
export const Copy = icon(CopyArt, "Copy");
export const CornerLeftUp = icon(CornerLeftUpArt, "CornerLeftUp");
export const CreditCard = icon(CreditCardArt, "CreditCard");
export const Database = icon(DatabaseArt, "Database");
export const Download = icon(DownloadArt, "Download");
export const Dumbbell = icon(DumbbellArt, "Dumbbell");
export const Ellipsis = icon(EllipsisArt, "Ellipsis");
export const Eraser = icon(EraserArt, "Eraser");
export const ExternalLink = icon(ExternalLinkArt, "ExternalLink");
export const Eye = icon(EyeArt, "Eye");
export const EyeOff = icon(EyeOffArt, "EyeOff");
export const FileDown = icon(FileDownArt, "FileDown");
export const FilePlus = icon(FilePlusArt, "FilePlus");
export const FileSpreadsheet = icon(FileSpreadsheetArt, "FileSpreadsheet");
export const FileText = icon(FileTextArt, "FileText");
export const FileUp = icon(FileUpArt, "FileUp");
export const Flag = icon(FlagArt, "Flag");
export const FlaskConical = icon(FlaskConicalArt, "FlaskConical");
export const FolderInput = icon(FolderInputArt, "FolderInput");
export const FolderOpen = icon(FolderOpenArt, "FolderOpen");
export const FolderPlus = icon(FolderPlusArt, "FolderPlus");
export const Forward = icon(ForwardArt, "Forward");
export const Frown = icon(FrownArt, "Frown");
export const Globe = icon(GlobeArt, "Globe");
export const GraduationCap = icon(GraduationCapArt, "GraduationCap");
export const GripVertical = icon(GripVerticalArt, "GripVertical");
export const Hand = icon(HandArt, "Hand");
export const Hash = icon(HashArt, "Hash");
export const Heading2 = icon(Heading2Art, "Heading2");
export const Heart = icon(HeartArt, "Heart");
export const HelpCircle = icon(HelpCircleArt, "HelpCircle");
export const History = icon(HistoryArt, "History");
export const Hourglass = icon(HourglassArt, "Hourglass");
export const ImageIcon = icon(ImageIconArt, "ImageIcon");
export const ImagePlus = icon(ImagePlusArt, "ImagePlus");
export const Images = icon(ImagesArt, "Images");
export const Info = icon(InfoArt, "Info");
export const Italic = icon(ItalicArt, "Italic");
export const KeyRound = icon(KeyRoundArt, "KeyRound");
export const LayoutTemplate = icon(LayoutTemplateArt, "LayoutTemplate");
export const Lightbulb = icon(LightbulbArt, "Lightbulb");
export const Link = icon(LinkArt, "Link");
export const Link2 = icon(Link2Art, "Link2");
export const List = icon(ListArt, "List");
export const ListChecks = icon(ListChecksArt, "ListChecks");
export const ListOrdered = icon(ListOrderedArt, "ListOrdered");
export const ListTodo = icon(ListTodoArt, "ListTodo");
export const Loader2 = icon(Loader2Art, "Loader2");
export const Lock = icon(LockArt, "Lock");
export const LockKeyhole = icon(LockKeyholeArt, "LockKeyhole");
export const LockOpen = icon(LockOpenArt, "LockOpen");
export const LogIn = icon(LogInArt, "LogIn");
export const LogOut = icon(LogOutArt, "LogOut");
export const Mail = icon(MailArt, "Mail");
export const MapPin = icon(MapPinArt, "MapPin");
export const Maximize = icon(MaximizeArt, "Maximize");
export const Megaphone = icon(MegaphoneArt, "Megaphone");
export const Meh = icon(MehArt, "Meh");
export const MessageCircle = icon(MessageCircleArt, "MessageCircle");
export const MessageCirclePlus = icon(MessageCirclePlusArt, "MessageCirclePlus");
export const MessageSquare = icon(MessageSquareArt, "MessageSquare");
export const MessageSquarePlus = icon(MessageSquarePlusArt, "MessageSquarePlus");
export const MessageSquareText = icon(MessageSquareTextArt, "MessageSquareText");
export const MessagesSquare = icon(MessagesSquareArt, "MessagesSquare");
export const Mic = icon(MicArt, "Mic");
export const Minimize = icon(MinimizeArt, "Minimize");
export const Minus = icon(MinusArt, "Minus");
export const MonitorPlay = icon(MonitorPlayArt, "MonitorPlay");
export const MoreHorizontal = icon(MoreHorizontalArt, "MoreHorizontal");
export const Music = icon(MusicArt, "Music");
export const Network = icon(NetworkArt, "Network");
export const PanelLeft = icon(PanelLeftArt, "PanelLeft");
export const PanelRightClose = icon(PanelRightCloseArt, "PanelRightClose");
export const PanelRightOpen = icon(PanelRightOpenArt, "PanelRightOpen");
export const Paperclip = icon(PaperclipArt, "Paperclip");
export const Pause = icon(PauseArt, "Pause");
export const Pencil = icon(PencilArt, "Pencil");
export const Phone = icon(PhoneArt, "Phone");
export const PhoneCall = icon(PhoneCallArt, "PhoneCall");
export const PhoneOff = icon(PhoneOffArt, "PhoneOff");
export const Pin = icon(PinArt, "Pin");
export const PinOff = icon(PinOffArt, "PinOff");
export const Plane = icon(PlaneArt, "Plane");
export const Play = icon(PlayArt, "Play");
export const Plus = icon(PlusArt, "Plus");
export const QrCode = icon(QrCodeArt, "QrCode");
export const Quote = icon(QuoteArt, "Quote");
export const Receipt = icon(ReceiptArt, "Receipt");
export const RefreshCw = icon(RefreshCwArt, "RefreshCw");
export const Repeat = icon(RepeatArt, "Repeat");
export const Reply = icon(ReplyArt, "Reply");
export const RotateCcw = icon(RotateCcwArt, "RotateCcw");
export const RotateCw = icon(RotateCwArt, "RotateCw");
export const Ruler = icon(RulerArt, "Ruler");
export const Save = icon(SaveArt, "Save");
export const Search = icon(SearchArt, "Search");
export const Send = icon(SendArt, "Send");
export const Settings = icon(SettingsArt, "Settings");
export const Settings2 = icon(Settings2Art, "Settings2");
export const Shapes = icon(ShapesArt, "Shapes");
export const Share = icon(ShareArt, "Share");
export const Shield = icon(ShieldArt, "Shield");
export const ShieldCheck = icon(ShieldCheckArt, "ShieldCheck");
export const ShoppingBag = icon(ShoppingBagArt, "ShoppingBag");
export const SlidersHorizontal = icon(SlidersHorizontalArt, "SlidersHorizontal");
export const Smartphone = icon(SmartphoneArt, "Smartphone");
export const Smile = icon(SmileArt, "Smile");
export const Square = icon(SquareArt, "Square");
export const Star = icon(StarArt, "Star");
export const Strikethrough = icon(StrikethroughArt, "Strikethrough");
export const Sun = icon(SunArt, "Sun");
export const Tag = icon(TagArt, "Tag");
export const Ticket = icon(TicketArt, "Ticket");
export const Trash2 = icon(Trash2Art, "Trash2");
export const TrendingDown = icon(TrendingDownArt, "TrendingDown");
export const TrendingUp = icon(TrendingUpArt, "TrendingUp");
export const Type = icon(TypeArt, "Type");
export const Underline = icon(UnderlineArt, "Underline");
export const Undo2 = icon(Undo2Art, "Undo2");
export const Unlink = icon(UnlinkArt, "Unlink");
export const Upload = icon(UploadArt, "Upload");
export const User = icon(UserArt, "User");
export const UserArrowLeftRight = icon(UserArrowLeftRightArt, "UserArrowLeftRight");
export const UserMinus = icon(UserMinusArt, "UserMinus");
export const UserPen = icon(UserPenArt, "UserPen");
export const UserPlus = icon(UserPlusArt, "UserPlus");
export const UserRound = icon(UserRoundArt, "UserRound");
export const Users = icon(UsersArt, "Users");
export const Video = icon(VideoArt, "Video");
export const Vk = icon(VkArt, "Vk");
export const Volume2 = icon(Volume2Art, "Volume2");
export const Wallet = icon(WalletArt, "Wallet");
export const WifiOff = icon(WifiOffArt, "WifiOff");
export const Wrench = icon(WrenchArt, "Wrench");
export const X = icon(XArt, "X");
export const XCircle = icon(XCircleArt, "XCircle");
