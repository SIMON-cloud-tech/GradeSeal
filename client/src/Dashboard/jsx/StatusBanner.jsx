import '../css/StatusBanner.css';

const ICONS = {
  error: '✕',
  warning: '!',
  success: '✓',
};

const StatusBanner = ({ banner, onClose }) => {
  if (!banner || !banner.message) return null;

  const variant = ['error', 'warning', 'success'].includes(banner.type)
    ? banner.type
    : 'error';

  return (
    <div role="alert" className={`status-banner status-banner--${variant}`}>
      <div className="status-banner__content">
        <span className="status-banner__badge" aria-hidden="true">
          {ICONS[variant]}
        </span>
        <div className="status-banner__text">
          {banner.title && <p className="status-banner__title">{banner.title}</p>}
          <p className="status-banner__message">{banner.message}</p>
        </div>
      </div>

      {onClose && (
        <button
          type="button"
          onClick={onClose}
          aria-label="Dismiss notification"
          className="status-banner__dismiss"
        >
          Dismiss
        </button>
      )}
    </div>
  );
};

export default StatusBanner;
