const catchError = (err, req, res, next) => {
  const statusCode = err?.statusCode || 500;
  const isProd = process.env.NODE_ENV === "production";
  const isInternal = statusCode >= 500 && !err?.isOperational;

  res.status(statusCode).json({
    success: false,
    message: isProd && isInternal ? "Internal server error" : err?.message || "Internal server error",
  });
};

export default catchError;
