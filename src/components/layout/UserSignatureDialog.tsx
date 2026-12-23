import { PenLine } from 'lucide-react';
import { BaseModal } from '@/components/shared/BaseModal';
import type { UserSignatureService } from '@/services/user-profile/userSignatureService';
import UserSignaturePanel from './UserSignaturePanel';

interface UserSignatureDialogProps {
  uid: string;
  onClose: () => void;
  service?: UserSignatureService;
}

/** Signature and stamp on their own, for the clinical forms that ask for them in place. */
export default function UserSignatureDialog({ uid, onClose, service }: UserSignatureDialogProps) {
  return (
    <BaseModal
      isOpen={true}
      onClose={onClose}
      title="Mi firma y timbre"
      icon={<PenLine size={18} />}
      size="lg"
      closeOnBackdrop={false}
      dataTestId="user-signature-dialog"
    >
      <UserSignaturePanel uid={uid} onClose={onClose} service={service} />
    </BaseModal>
  );
}
