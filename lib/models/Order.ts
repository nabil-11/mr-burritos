import mongoose, { Schema, model, models } from 'mongoose'
import { DEFAULT_ORDER_SOURCE, ORDER_SOURCES } from '../orderSource'
import { TillAuthorSchema } from '../till/author'

const OrderItemSchema = new Schema(
  {
    product: { type: Schema.Types.ObjectId, ref: 'Product', required: true },
    productName: { ar: String, fr: String },
    quantity: { type: Number, required: true, min: 1 },
    unitPrice: { type: Number, required: true },
    supplements: [
      {
        supplement: { type: Schema.Types.ObjectId, ref: 'Supplement' },
        name: { ar: String, fr: String },
        price: Number,
      },
    ],
    notes: { type: String, default: '' },
  },
  { _id: false }
)

const OrderSchema = new Schema(
  {
    orderNumber: { type: String, required: true, unique: true },
    customer: {
      name: { type: String, required: true },
      phone: { type: String, required: true },
      email: { type: String, default: '' },
      address: { type: String, default: '' },
      latitude: { type: Number },
      longitude: { type: Number },
    },
    items: [OrderItemSchema],
    subtotal: { type: Number, required: true },
    // What came off the subtotal, and why. Stored on the order rather than
    // recomputed, so changing the promo later never rewrites past receipts.
    discount: {
      label: { type: String, default: '' },
      rate: { type: Number, default: 0 },
      amount: { type: Number, default: 0 },
    },
    // The promo code typed on the website, and its own share of `discount` —
    // which stays the whole reduction, so every receipt and total reads it as
    // before. Also how a code's uses are counted (lib/promoCodes).
    promo: {
      code: { type: String, default: '' },
      amount: { type: Number, default: 0 },
    },
    // What was added to the subtotal, and why. The counterpart of `discount`,
    // stored the same way and for the same reason: a supplement agreed at the
    // counter — a fee, an extra portion, a delivery arranged on the spot —
    // must still read the same on the ticket a month later.
    surcharge: {
      label: { type: String, default: '' },
      amount: { type: Number, default: 0 },
    },
    total: { type: Number, required: true },
    type: {
      type: String,
      enum: ['delivery', 'pickup'],
      required: true,
    },
    // Channel the order came in through — site web, logiciel de caisse, or the
    // in-store kiosk. Distinct from `type`: a counter order can still be a
    // delivery, and a web order can still be picked up. Orders taken before this
    // field existed carry no value at all, so readers treat "missing" as unknown
    // rather than as the default.
    source: {
      type: String,
      enum: ORDER_SOURCES,
      default: DEFAULT_ORDER_SOURCE,
      index: true,
    },
    status: {
      type: String,
      enum: ['pending', 'confirmed', 'preparing', 'ready', 'delivered', 'cancelled'],
      default: 'pending',
    },
    deliveryCompany: {
      companyId: { type: Schema.Types.ObjectId, ref: 'DeliveryCompany', default: null },
      name: { type: String, default: '' },
      commission: { type: Number, default: 0 },
      // Le versement de la plateforme. Glovo encaisse le client tout de suite
      // et reverse à la semaine ou au mois : entre la livraison et le virement,
      // ce net est une créance. `paid` ne la lève que lorsque l'argent est
      // arrivé — voir lib/platformSettlement.
      //
      // Faux par défaut sur toutes les commandes, plateforme ou non : ce
      // drapeau ne veut rien dire tant qu'il n'y a pas de créance, et ce sont
      // `receivableOf()` et non ce champ qui décident s'il y en a une.
      paid: { type: Boolean, default: false },
      paidAt: { type: Date, default: null },
      /** Qui a pointé le versement — un e-mail, ou le nom de la caisse. */
      paidBy: { type: String, default: '' },
      /** Le versement qui l'a réglée, quand elle l'a été par un pointage groupé. */
      payout: { type: Schema.Types.ObjectId, ref: 'PlatformPayout', default: null },
      /** Sa référence, recopiée pour rester lisible sans jointure : « Glovo S38 ». */
      payoutRef: { type: String, default: '' },
      /** Posé seulement par /api/till/push : le pointage de la caisse qui a réglé cette commande sans versement. */
      tillPointage: { type: Schema.Types.ObjectId },
    },
    deliveryFee: { type: Number, default: 0, min: 0, max: 10 },
    // Le quartier choisi sur le site (lib/commerce), d'où vient le frais.
    // « Autre quartier » : frais à confirmer par téléphone, 0 tant que le
    // restaurant ne l'a pas fixé.
    deliveryZone: { type: String, default: '' },
    // Vrai quand `total` comprend déjà `deliveryFee` — toutes les commandes
    // depuis que le site facture la livraison. Les anciennes commandes web
    // portaient le frais à côté du total ; le suivi client doit savoir s'il
    // l'ajoute ou non.
    feeInTotal: { type: Boolean, default: false },
    // D'où vient le client : « ?src=sac » sur un QR code, « insta »… Nettoyé
    // côté serveur (lib/commerce normalizeRef). Vide pour la caisse et la borne.
    ref: { type: String, default: '' },
    // Un montant rectifié après coup, depuis la recette. Le total devient
    // sous-total − remise + supplément + livraison + correction : la remise du
    // caissier reste ce qu'elle était, et le ticket réimprimé tombe juste.
    // Le pourquoi est dans le journal de la recette.
    correction: {
      amount: { type: Number, default: 0 },
      label: { type: String, default: '' },
    },
    assignedDelivery: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    reference: { type: String, default: '' },
    notes: { type: String, default: '' },
    confirmedAt: { type: Date },
    // When each ending happened, stamped by whichever door moved the order
    // there (status route, cancel route, recette correction, lazy sweeps).
    // Absent on anything that ended before these existed: readers fall back to
    // `updatedAt`, which is only an approximation.
    readyAt: { type: Date },
    deliveredAt: { type: Date },
    cancelledAt: { type: Date },
    // True when the overdue sweep closed this order as « livrée » on its own,
    // rather than a person tapping it — what the manager alerts surface.
    autoSettled: { type: Boolean, default: false },
    preparationDuration: { type: Number, default: 30 },
    // Set when the caisse takes an order in hand: it accepted the order and
    // started the preparation clock, so the same countdown that runs on-site
    // orders should carry this one to "prête" on its own. Without it a web
    // order accepted at the till would sit in "en préparation" until the
    // overdue sweep cancelled it.
    autoReady: { type: Boolean, default: false },
    // How the customer paid, when the till recorded it. Absent on web orders
    // and on anything taken before the till asked: such an order reads as "not
    // recorded", never as cash. `change` is what the cashier handed back.
    payment: {
      method: { type: String, enum: ['cash', 'card', 'other'] },
      received: { type: Number },
      change: { type: Number },
    },
    // Till session this order belongs to. Stamped at creation: the order falls
    // into whichever recette was open at that instant and never moves to
    // another one. `null` means no session was open when it came in — a sale is
    // never blocked for want of an open till.
    recette: { type: Schema.Types.ObjectId, ref: 'Recette', default: null, index: true },
    // Posés seulement par /api/till/push (lib/till) : une commande venue de la
    // caisse garde le numéro qu'elle y porte ; s'il était déjà pris sur le
    // serveur, `orderNumber` est un numéro du serveur et `localNumber` celui
    // du ticket papier. `author` dit quelle caisse l'a poussée.
    localNumber: { type: String },
    author: { type: TillAuthorSchema },
    // Ce que la caisse a fait de la commande (préparée, annulée…), une ligne par
    // geste. `default: undefined` : une commande du site ne porte pas de tableau vide.
    tillEvents: {
      type: [
        new Schema(
          {
            kind: { type: String, required: true },
            at: { type: Date, required: true },
            by: { type: String, default: '' },
            deviceId: { type: Schema.Types.ObjectId },
            reason: { type: String, default: '' },
          },
          { _id: false }
        ),
      ],
      default: undefined,
    },
  },
  { timestamps: true }
)

// Les créances plateformes se lisent toujours de la même façon : une société,
// réglées ou non, les plus anciennes d'abord. Sans cet index, l'écran des
// règlements balaie toutes les commandes que le restaurant ait jamais prises.
OrderSchema.index({ 'deliveryCompany.name': 1, 'deliveryCompany.paid': 1, createdAt: -1 })
// Un code promo se compte à chaque commande qui le porte, et par client.
OrderSchema.index({ 'promo.code': 1, 'customer.phone': 1 }, { partialFilterExpression: { 'promo.code': { $gt: '' } } })

export const Order = models.Order || model('Order', OrderSchema)
export type OrderDoc = mongoose.InferSchemaType<typeof OrderSchema>
