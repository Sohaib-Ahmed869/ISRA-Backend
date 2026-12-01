const mongoose = require('mongoose');
const { z } = require('zod');
const { createError } = require('../utils/httpError');

// Parses req.body with a zod schema. Unknown keys are dropped; a ZodError becomes a 400 { error }.
function validate(schema) {
  return (req, res, next) => {
    req.body = schema.parse(req.body ?? {});
    next();
  };
}

// router.param() callback: an id that is not a valid ObjectId can never match a document.
function validateIdParam(req, res, next, value) {
  if (!mongoose.isValidObjectId(value)) throw createError(404, 'Not found');
  next();
}

const objectId = z
  .string()
  .refine((value) => mongoose.isValidObjectId(value), { message: 'Invalid id' });

const optionalText = z.string().trim().optional();

const seoSchema = z
  .object({
    metaTitle: optionalText,
    metaDescription: optionalText,
    canonical: optionalText,
    ogImage: optionalText,
    noindex: z.boolean().optional(),
  })
  .optional();

module.exports = { validate, validateIdParam, objectId, optionalText, seoSchema, z };
