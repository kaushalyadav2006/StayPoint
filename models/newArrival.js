const mongoose = require("mongoose");
const Schema = mongoose.Schema;

const newArrivalSchema = new Schema({
  listing: {
    type: Schema.Types.ObjectId,
    ref: "Listing",
    required: true,
    unique: true,
  },
  addedAt: {
    type: Date,
    required: true,
    default: Date.now,
  },
});

newArrivalSchema.index({ addedAt: -1, _id: -1 });

module.exports = mongoose.model("NewArrival", newArrivalSchema);
