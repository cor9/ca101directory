"use client";

import ImageUpload from "@/components/shared/image-upload";
import { GalleryUpload } from "@/components/submit/gallery-upload";
import { zodResolver } from "@hookform/resolvers/zod";
import { Plus, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import {
  type FieldError,
  type UseFormRegister,
  useFieldArray,
  useForm,
} from "react-hook-form";
import { toast } from "sonner";
import { z } from "zod";

// Fix: Separated imports to pull `Listing` type from data layer and action/schema from the actions layer.
import { deleteListing, updateListing } from "@/actions/listings";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { getCategoriesClient } from "@/data/categories-client";
import type { Listing } from "@/data/listings";
import type { UpdateListingSchema } from "@/lib/validations/listings";

// Form input type with strings for array fields (before transformation)
type FormInputType = Omit<
  z.infer<typeof UpdateListingSchema>,
  "categories" | "age_range" | "region"
> & {
  categories: string;
  age_range: string;
  region: string;
  secondary_locations: { city: string; state: string; zip: string }[];
};

// Form schema that matches FormInputType (strings for array fields)
const FormInputSchema = z.object({
  listing_name: z.string().min(1, "Listing name is required."),
  status: z.enum(["Live", "Pending", "Draft", "Archived", "Rejected"]),
  website: z
    .union([z.string().url({ message: "Invalid URL format." }), z.literal("")])
    .optional(),
  email: z
    .union([
      z.string().email({ message: "Invalid email format." }),
      z.literal(""),
    ])
    .optional(),
  phone: z.string().optional(),
  what_you_offer: z.string().optional(),
  is_claimed: z.boolean(),
  // Extended fields for comprehensive admin editing
  city: z.string().optional(),
  state: z.string().optional(),
  zip: z.string().optional(),
  facebook_url: z
    .union([z.string().url({ message: "Invalid URL format." }), z.literal("")])
    .optional(),
  instagram_url: z
    .union([z.string().url({ message: "Invalid URL format." }), z.literal("")])
    .optional(),
  video_url: z
    .union([z.string().url({ message: "Invalid Video URL." }), z.literal("")])
    .optional()
    .refine(
      (val) =>
        !val || val === "" || val.includes("youtu") || val.includes("vimeo"),
      { message: "Video URL must be YouTube or Vimeo." },
    ),
  // Promo video link (Pro marketing)
  custom_link_url: z
    .union([z.string().url({ message: "Invalid URL format." }), z.literal("")])
    .optional(),
  plan: z.string().optional(),
  is_active: z.boolean(),
  featured: z.boolean(),
  // Detailed Profile Fields
  why_is_it_unique: z.string().optional(),
  format: z.string().optional(),
  extras_notes: z.string().optional(),
  // Images
  profile_image: z.string().optional(),
  gallery: z.string().optional(),
  // Badges/Compliance
  is_approved_101: z.boolean().optional(),
  ca_permit_required: z.boolean().optional(),
  is_bonded: z.boolean().optional(),
  bond_number: z.string().optional(),
  // Array fields as strings (will be converted to arrays before submission)
  categories: z.string().optional(),
  age_range: z.string().optional(),
  region: z.string().optional(),
  secondary_locations: z
    .array(
      z.object({
        city: z.string(),
        state: z.string(),
        zip: z.string().optional(),
      }),
    )
    .optional(),
});

interface AdminEditFormProps {
  listing: Listing;
  onFinished?: (result: Awaited<ReturnType<typeof updateListing>>) => void;
}

interface FormInputProps {
  id: keyof FormInputType;
  label: string;
  register: UseFormRegister<FormInputType>;
  error?: FieldError;
  disabled?: boolean;
  helpText?: string | null;
  type?: string;
}

interface FormSelectProps {
  id: keyof FormInputType;
  label: string;
  register: UseFormRegister<FormInputType>;
  children: React.ReactNode;
  disabled?: boolean;
}

interface FormCheckboxProps {
  id: keyof FormInputType;
  label: string;
  register: UseFormRegister<FormInputType>;
  disabled?: boolean;
}

interface FormTextareaProps {
  id: keyof FormInputType;
  label: string;
  register: UseFormRegister<FormInputType>;
  disabled?: boolean;
  rows?: number;
}

export function AdminEditForm({ listing, onFinished }: AdminEditFormProps) {
  const [isPending, startTransition] = useTransition();
  const router = useRouter();
  const [categories, setCategories] = useState<
    Array<{ id: string; category_name: string }>
  >([]);
  const [categoryNames, setCategoryNames] = useState<string>("");
  const [profileImageUrl, setProfileImageUrl] = useState<string>(
    listing.profile_image || "",
  );
  const [galleryImages, setGalleryImages] = useState<string[]>(() => {
    if (typeof listing.gallery === "string") {
      try {
        const parsed = JSON.parse(listing.gallery) || [];
        if (Array.isArray(parsed)) {
          return parsed.map((e: any) =>
            typeof e === "string" ? e : e?.url || e?.src || "",
          );
        }
        return [];
      } catch {
        return [];
      }
    }
    return Array.isArray(listing.gallery)
      ? (listing.gallery as any[]).map((e) =>
          typeof e === "string" ? e : e?.url || e?.src || "",
        )
      : [];
  });
  const [galleryCaptions, setGalleryCaptions] = useState<string[]>(() => {
    if (typeof listing.gallery === "string") {
      try {
        const parsed = JSON.parse(listing.gallery) || [];
        if (Array.isArray(parsed)) {
          return parsed.map((e: any) =>
            typeof e === "object" && typeof e?.caption === "string"
              ? e.caption
              : "",
          );
        }
        return [];
      } catch {
        return [];
      }
    }
    return Array.isArray(listing.gallery)
      ? (listing.gallery as any[]).map((e) =>
          typeof e === "object" && typeof (e as any).caption === "string"
            ? (e as any).caption
            : "",
        )
      : [];
  });
  const [isImageUploading, setIsImageUploading] = useState(false);
  const [isGalleryUploading, setIsGalleryUploading] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  // Fetch categories and convert UUIDs to names
  useEffect(() => {
    const fetchCategories = async () => {
      try {
        const fetchedCategories = await getCategoriesClient();
        setCategories(fetchedCategories);

        // Convert category UUIDs to names
        if (listing.categories && listing.categories.length > 0) {
          const names = listing.categories
            .map((uuid) => {
              const category = fetchedCategories.find((cat) => cat.id === uuid);
              return category ? category.category_name : uuid; // fallback to UUID if not found
            })
            .join(", ");
          setCategoryNames(names);
          console.log(
            "Converted category UUIDs to names:",
            listing.categories,
            "->",
            names,
          );
        }
      } catch (error) {
        console.error("Error fetching categories:", error);
        // Fallback to showing UUIDs if fetch fails
        setCategoryNames(listing.categories?.join(", ") || "");
      }
    };

    fetchCategories();
  }, [listing.categories]);

  const form = useForm<FormInputType>({
    resolver: zodResolver(FormInputSchema),
    mode: "onSubmit", // Changed from onChange to reduce false validation errors
    reValidateMode: "onSubmit",
    criteriaMode: "all",
    defaultValues: {
      listing_name: listing.listing_name || "",
      status:
        (listing.status as
          | "Live"
          | "Pending"
          | "Draft"
          | "Archived"
          | "Rejected") || "Draft",
      website: listing.website || "",
      email: listing.email || "",
      phone: listing.phone || "",
      what_you_offer: listing.what_you_offer || "",
      is_claimed: listing.is_claimed || false,
      // Extended fields
      city: listing.city || "",
      state: listing.state || "",
      zip: String(listing.zip || ""),
      facebook_url: listing.facebook_url || "",
      instagram_url: listing.instagram_url || "",
      video_url: (listing as any).video_url || "",
      custom_link_url: (listing as any).custom_link_url || "",
      plan: listing.plan || "Free",
      is_active: listing.is_active ?? false,
      featured: listing.featured ?? false,
      // Detailed profile fields
      why_is_it_unique: listing.why_is_it_unique || "",
      format: listing.format || "",
      extras_notes: listing.extras_notes || "",
      // Images
      profile_image: listing.profile_image || "",
      gallery:
        typeof listing.gallery === "string"
          ? listing.gallery
          : JSON.stringify(
              Array.isArray(listing.gallery) ? listing.gallery : [],
            ),
      // Badges/Compliance
      is_approved_101: listing.is_approved_101 ?? false,
      ca_permit_required: listing.ca_permit_required ?? false,
      is_bonded: listing.is_bonded ?? false,
      bond_number: listing.bond_number || "",
      // Array fields converted to comma-separated strings for form input
      categories: listing.categories?.join(", ") || "", // Start with UUIDs, will be updated
      age_range: listing.age_range?.join(", ") || "",
      region: listing.region?.join(", ") || "",
      secondary_locations: listing.secondary_locations || [],
    },
  });

  const {
    fields: locationFields,
    append: appendLocation,
    remove: removeLocation,
  } = useFieldArray({
    control: form.control,
    name: "secondary_locations",
  });

  // Update form when category names are ready
  useEffect(() => {
    if (categoryNames) {
      form.setValue("categories", categoryNames);
    }
  }, [categoryNames, form]);

  useEffect(() => {
    setSubmitError(null);
  }, [listing.id]);

  // Debug form state
  console.log("Form state:", {
    isValid: form.formState.isValid,
    errors: form.formState.errors,
    isSubmitting: form.formState.isSubmitting,
    isPending,
  });

  const handleDelete = async () => {
    if (
      !window.confirm(
        "Are you sure you want to delete this listing? This action cannot be undone.",
      )
    ) {
      return;
    }

    try {
      startTransition(async () => {
        const res = await deleteListing(listing.id);
        if (res.status === "success") {
          toast.success("Listing deleted successfully.");
          if (onFinished) {
            // Mock a successful update response to close the modal/refresh
            onFinished({
              status: "success",
              message: "Listing deleted successfully.",
              data: null,
            });
          } else {
            router.push("/dashboard/admin/listings");
          }
        } else {
          toast.error(res.message || "Failed to delete listing.");
        }
      });
    } catch (error) {
      console.error("Delete error:", error);
      toast.error("An unexpected error occurred.");
    }
  };

  const onSubmit = (values: FormInputType) => {
    setSubmitError(null);
    console.log("Form submission started with values:", values);
    console.log("Available categories:", categories);

    // Note: We can now handle both UUIDs and category names, so we don't need to wait for categories to load

    try {
      startTransition(() => {
        try {
          // Process form values before submission
          const processedValues = { ...values };

          if (values.categories?.trim()) {
            // Keep category names as-is (don't convert to UUIDs)
            const categoryNames = values.categories
              .split(",")
              .map((name) => name.trim())
              .filter(Boolean);

            processedValues.categories = categoryNames.join(", ");
            console.log(
              "Keeping categories as names:",
              processedValues.categories,
            );
          } else {
            // If no categories specified, set to empty string
            processedValues.categories = "";
          }

          console.log("Final processed values:", processedValues);

          // Convert string arrays to comma-separated strings for the server schema transformer
          const serverValues: any = {
            ...processedValues,
            // The server schema will handle the comma-separated string to array conversion
            categories: processedValues.categories || "",
            age_range: processedValues.age_range || "",
            region: processedValues.region || "",
            // Ensure all fields are properly formatted
            website: processedValues.website?.trim() || "",
            email: processedValues.email?.trim() || "",
            phone: processedValues.phone?.trim() || "",
            city: processedValues.city?.trim() || "",
            state: processedValues.state?.trim() || "",
            zip: processedValues.zip?.trim() || "",
            format: processedValues.format?.trim() || "",
            facebook_url: processedValues.facebook_url?.trim() || "",
            instagram_url: processedValues.instagram_url?.trim() || "",
            video_url: processedValues.video_url?.trim() || "",
            custom_link_url: processedValues.custom_link_url?.trim() || "",
            custom_link_name:
              (processedValues.custom_link_url?.trim() || "").length > 0
                ? "Promo Video"
                : (processedValues as any).custom_link_name,
            secondary_locations: processedValues.secondary_locations || [],
          };

          // Attach images and compliance fields
          // Use form values directly to avoid state timing issues
          serverValues.profile_image = form.getValues("profile_image") || "";
          serverValues.gallery = form.getValues("gallery") || "[]";

          console.log(
            "[Admin Edit] Submitting with profile_image:",
            serverValues.profile_image,
          );
          console.log(
            "[Admin Edit] Submitting with gallery:",
            serverValues.gallery,
          );
          console.log("[Admin Edit] Server values:", serverValues);

          updateListing(
            listing.id,
            serverValues as unknown as z.infer<typeof UpdateListingSchema>,
          )
            .then((res) => {
              console.log("UpdateListing response:", res);

              if (res.status === "success") {
                setSubmitError(null);
              } else {
                const message =
                  res.message || "Database Error: Failed to update listing.";
                setSubmitError(message);
                toast.error(message);
              }

              // Pass the entire response to the parent component to handle side-effects
              if (onFinished) {
                onFinished(res);
              } else if (res.status === "success") {
                // Default behavior: redirect to admin listings page
                router.push("/dashboard/admin/listings");
              }
            })
            .catch((error) => {
              console.error("UpdateListing error:", error);
              const fallbackMessage = "An unexpected error occurred.";
              setSubmitError(fallbackMessage);
              toast.error(fallbackMessage);
              if (onFinished) {
                onFinished({
                  status: "error",
                  message: fallbackMessage,
                });
              }
            });
        } catch (innerError) {
          console.error("Error in startTransition:", innerError);
          const fallbackMessage = "Form processing error occurred.";
          setSubmitError(fallbackMessage);
          toast.error(fallbackMessage);
          if (onFinished) {
            onFinished({
              status: "error",
              message: fallbackMessage,
            });
          }
        }
      });
    } catch (outerError) {
      console.error("Error in onSubmit:", outerError);
      const fallbackMessage = "Form submission error occurred.";
      setSubmitError(fallbackMessage);
      toast.error(fallbackMessage);
      if (onFinished) {
        onFinished({
          status: "error",
          message: fallbackMessage,
        });
      }
    }
  };

  // FIX: Make the `helpText` prop optional by providing a default value.
  const FormInput = ({
    id,
    label,
    register,
    error,
    disabled,
    helpText = null,
    ...props
  }: FormInputProps) => (
    <div className="space-y-1">
      <label htmlFor={id} className="block text-sm font-medium text-ink">
        {label}
      </label>
      <input
        id={id}
        {...register(id)}
        className="w-full bg-surface border border-input rounded-md px-3 py-2 text-sm focus:ring-2 focus:ring-primary focus:outline-none text-ink"
        disabled={disabled}
        {...props}
      />
      {helpText && <p className="text-xs text-ink mt-1">{helpText}</p>}
      {error && <p className="text-sm text-red-500 mt-1">{error?.message}</p>}
    </div>
  );

  const FormSelect = ({
    id,
    label,
    register,
    children,
    disabled,
  }: FormSelectProps) => (
    <div className="space-y-1">
      <label htmlFor={id} className="block text-sm font-medium text-ink">
        {label}
      </label>
      <select
        id={id}
        {...register(id)}
        className="w-full bg-surface border border-input rounded-md px-3 py-2 text-sm focus:ring-2 focus:ring-primary focus:outline-none text-ink"
        disabled={disabled}
      >
        {children}
      </select>
    </div>
  );

  const FormCheckbox = ({
    id,
    label,
    register,
    disabled,
  }: FormCheckboxProps) => (
    <div className="flex items-center gap-2 pt-4">
      <input
        type="checkbox"
        id={id}
        {...register(id)}
        className="h-4 w-4 rounded border-gray-300 text-primary focus:ring-primary"
        disabled={disabled}
      />
      <label htmlFor={id} className="text-ink">
        {label}
      </label>
    </div>
  );

  const FormTextarea = ({
    id,
    label,
    register,
    disabled,
    rows = 3,
  }: FormTextareaProps) => (
    <div className="space-y-1">
      <label htmlFor={id} className="block text-sm font-medium text-ink">
        {label}
      </label>
      <textarea
        id={id}
        {...register(id)}
        rows={rows}
        className="w-full bg-surface border border-input rounded-md px-3 py-2 text-sm focus:ring-2 focus:ring-primary focus:outline-none text-ink"
        disabled={disabled}
      />
    </div>
  );

  return (
    <form
      onSubmit={form.handleSubmit(onSubmit, (errors) => {
        console.error("Form validation errors:", errors);
        const validationMessage =
          "Please fix the highlighted fields before saving.";
        setSubmitError(validationMessage);
        toast.error(validationMessage);
      })}
      className="space-y-6 max-h-[70vh] overflow-y-auto pr-4"
    >
      {submitError && (
        <div className="rounded-md border border-red-200 bg-red-50 p-4 text-sm text-red-700">
          {submitError}
        </div>
      )}
      {/* Show form validation status */}
      {Object.keys(form.formState.errors).length > 0 && (
        <div className="bg-red-50 border border-red-200 rounded-md p-4">
          <h4 className="text-red-800 font-semibold mb-2">Form Errors:</h4>
          <ul className="text-sm text-red-700 space-y-1">
            {Object.entries(form.formState.errors).map(([field, error]) => (
              <li key={field}>
                <strong>{field}:</strong> {error?.message}
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* --- Basic Information --- */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <FormInput
          id="listing_name"
          label="Listing Name"
          register={form.register}
          error={form.formState.errors.listing_name}
          disabled={isPending}
        />
        <FormSelect
          id="status"
          label="Status"
          register={form.register}
          disabled={isPending}
        >
          <option value="Live">Live</option>
          <option value="Pending">Pending</option>
          <option value="Draft">Draft</option>
          <option value="Archived">Archived</option>
          <option value="Rejected">Rejected</option>
        </FormSelect>
        <FormInput
          id="website"
          label="Website"
          register={form.register}
          error={form.formState.errors.website}
          disabled={isPending}
        />
        <FormInput
          id="email"
          label="Email"
          register={form.register}
          error={form.formState.errors.email}
          disabled={isPending}
          type="email"
        />
        <FormInput
          id="phone"
          label="Phone"
          register={form.register}
          error={form.formState.errors.phone}
          disabled={isPending}
        />
        <FormInput
          id="plan"
          label="Plan"
          register={form.register}
          error={form.formState.errors.plan}
          disabled={isPending}
        />
      </div>

      <hr className="my-6 border-border" />

      {/* --- Images --- */}
      <div>
        <h3 className="text-md font-semibold mb-2 text-ink">Images</h3>
        <div className="space-y-4">
          {/* Profile Image (Logo/Main Image) */}
          <div>
            <p className="block text-sm font-medium text-ink mb-2">
              Profile Image (Logo/Main Image)
            </p>
            <p className="text-sm text-text-muted mb-2">
              This is the main image that appears on the listing card and
              profile page.
              {form.watch("plan") !== "Free" &&
                " Required for Standard/Pro plans."}
            </p>
            <div className="h-48 border-2 border-dashed border-gray-300 rounded-lg">
              <ImageUpload listingId={listing.id}
                currentImageUrl={profileImageUrl}
                onUploadChange={(status) => {
                  setIsImageUploading(status.isUploading);
                  if (status.imageId) {
                    console.log(
                      "[Admin Edit] Profile image uploaded:",
                      status.imageId,
                    );
                    setProfileImageUrl(status.imageId);
                    form.setValue("profile_image", status.imageId);
                  }
                }}
                type="image"
              />
            </div>
          </div>

          {/* Gallery Images */}
          <div>
            <p className="block text-sm font-medium text-ink mb-2">
              Gallery Images
            </p>
            <GalleryUpload listingId={listing.id}
              maxImages={12}
              currentImages={galleryImages}
              onImagesChange={(images) => {
                console.log("[Admin Edit] Gallery images changed:", images);
                setGalleryImages(images);
                const objects = images
                  .map((url, i) =>
                    url ? { url, caption: galleryCaptions[i] || "" } : null,
                  )
                  .filter(Boolean);
                form.setValue("gallery", JSON.stringify(objects));
              }}
              onUploadingChange={setIsGalleryUploading}
            />
            {/* Captions per image */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mt-3">
              {galleryImages.map((url, index) =>
                url ? (
                  <div key={`admin-caption-${index}`} className="space-y-1">
                    <label
                      htmlFor={`admin-caption-${index}`}
                      className="block text-sm font-medium text-ink"
                    >
                      Caption for image {index + 1}
                    </label>
                    <textarea
                      id={`admin-caption-${index}`}
                      rows={3}
                      value={galleryCaptions[index] || ""}
                      onChange={(e) => {
                        const next = [...galleryCaptions];
                        next[index] = e.target.value;
                        setGalleryCaptions(next);
                        const objects = galleryImages
                          .map((u, i) =>
                            u
                              ? {
                                  url: u,
                                  caption:
                                    i === index
                                      ? e.target.value
                                      : next[i] || "",
                                }
                              : null,
                          )
                          .filter(Boolean);
                        form.setValue("gallery", JSON.stringify(objects));
                      }}
                      className="w-full bg-surface border border-input rounded-md px-3 py-2 text-sm focus:ring-2 focus:ring-primary focus:outline-none text-ink"
                    />
                  </div>
                ) : null,
              )}
            </div>
            <p className="text-xs text-ink mt-1">
              Up to 12 gallery images for Pro; Standard may use fewer as needed.
            </p>
          </div>
        </div>
      </div>

      {/* --- Location Details --- */}
      <div>
        <h3 className="text-md font-semibold mb-2 text-ink">
          Location Details
        </h3>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <FormInput
            id="city"
            label="City"
            register={form.register}
            error={form.formState.errors.city}
            disabled={isPending}
          />
          <FormInput
            id="state"
            label="State"
            register={form.register}
            error={form.formState.errors.state}
            disabled={isPending}
          />
          <FormInput
            id="zip"
            label="Zip Code"
            register={form.register}
            error={form.formState.errors.zip}
            disabled={isPending}
          />
        </div>
      </div>

      {/* --- Secondary Locations --- */}
      <div>
        <div className="flex items-center justify-between mb-2">
          <h3 className="text-md font-semibold text-ink">
            Secondary Locations
          </h3>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => appendLocation({ city: "", state: "", zip: "" })}
          >
            <Plus className="w-4 h-4 mr-2" />
            Add Location
          </Button>
        </div>

        <div className="space-y-4">
          {locationFields.map((field, index) => (
            <div
              key={field.id}
              className="grid grid-cols-1 md:grid-cols-7 gap-4 items-end bg-surface border border-input p-4 rounded-lg"
            >
              <div className="space-y-1 md:col-span-2">
                <label
                  htmlFor={`loc-${index}-city`}
                  className="block text-sm font-medium text-ink"
                >
                  City
                </label>
                <input
                  id={`loc-${index}-city`}
                  {...form.register(
                    `secondary_locations.${index}.city` as const,
                  )}
                  placeholder="City"
                  className="w-full bg-surface border border-input rounded-md px-3 py-2 text-sm focus:ring-2 focus:ring-primary focus:outline-none text-ink"
                  disabled={isPending}
                />
              </div>
              <div className="space-y-1 md:col-span-2">
                <label
                  htmlFor={`loc-${index}-state`}
                  className="block text-sm font-medium text-ink"
                >
                  State
                </label>
                <input
                  id={`loc-${index}-state`}
                  {...form.register(
                    `secondary_locations.${index}.state` as const,
                  )}
                  placeholder="State"
                  className="w-full bg-surface border border-input rounded-md px-3 py-2 text-sm focus:ring-2 focus:ring-primary focus:outline-none text-ink"
                  disabled={isPending}
                />
              </div>
              <div className="space-y-1 md:col-span-2">
                <label
                  htmlFor={`loc-${index}-zip`}
                  className="block text-sm font-medium text-ink"
                >
                  ZIP
                </label>
                <input
                  id={`loc-${index}-zip`}
                  {...form.register(
                    `secondary_locations.${index}.zip` as const,
                  )}
                  placeholder="ZIP"
                  className="w-full bg-surface border border-input rounded-md px-3 py-2 text-sm focus:ring-2 focus:ring-primary focus:outline-none text-ink"
                  disabled={isPending}
                />
              </div>
              <div className="md:col-span-1">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="text-red-500 hover:text-red-700 hover:bg-red-50"
                  onClick={() => removeLocation(index)}
                >
                  <Trash2 className="w-4 h-4" />
                </Button>
              </div>
            </div>
          ))}
          {locationFields.length === 0 && (
            <p className="text-sm text-text-muted italic">
              No secondary locations added.
            </p>
          )}
        </div>
      </div>

      <hr className="my-6 border-border" />

      {/* --- Categorization --- */}
      <div>
        <h3 className="text-md font-semibold mb-2 text-ink">Categorization</h3>
        <div className="space-y-4">
          {/* Categories as Checkboxes */}
          <div className="space-y-2">
            <Label>Categories</Label>
            <div className="grid grid-cols-2 gap-2 max-h-48 overflow-y-auto border rounded p-3">
              {categories.map((category) => {
                const currentCategories =
                  form.watch("categories")?.split(", ").filter(Boolean) || [];
                const isChecked = currentCategories.includes(
                  category.category_name,
                );

                return (
                  <label
                    key={category.id}
                    className="flex items-center space-x-2 cursor-pointer"
                  >
                    <input
                      type="checkbox"
                      checked={isChecked}
                      disabled={isPending}
                      onChange={(e) => {
                        const current = currentCategories;
                        const newCategories = e.target.checked
                          ? [...current, category.category_name]
                          : current.filter((c) => c !== category.category_name);
                        form.setValue("categories", newCategories.join(", "));
                      }}
                      className="rounded border-gray-300"
                    />
                    <span className="text-sm">{category.category_name}</span>
                  </label>
                );
              })}
            </div>
          </div>

          {/* Service Format Tags as Checkboxes */}
          <div className="space-y-2">
            <Label>Service Format Tags</Label>
            <div className="space-y-2">
              {["online", "in-person", "hybrid"].map((tag) => {
                const currentTags =
                  form.watch("age_range")?.split(", ").filter(Boolean) || [];
                const isChecked = currentTags.includes(tag);

                return (
                  <label
                    key={tag}
                    className="flex items-center space-x-2 cursor-pointer"
                  >
                    <input
                      type="checkbox"
                      checked={isChecked}
                      disabled={isPending}
                      onChange={(e) => {
                        const current = currentTags;
                        const newTags = e.target.checked
                          ? [...current, tag]
                          : current.filter((t) => t !== tag);
                        form.setValue("age_range", newTags.join(", "));
                      }}
                      className="rounded border-gray-300"
                    />
                    <span className="text-sm capitalize">
                      {tag.replace("-", " ")}
                    </span>
                  </label>
                );
              })}
            </div>
          </div>

          {/* Region as Checkboxes */}
          <div className="space-y-2">
            <Label>Region</Label>
            <div className="grid grid-cols-2 gap-2 max-h-48 overflow-y-auto border rounded p-3">
              {[
                "West Coast",
                "Southwest",
                "Southeast",
                "Midwest",
                "Northeast",
                "Mid-Atlantic",
                "Pacific Northwest",
                "Rocky Mountain",
                "Canada",
                "Global (Online Only)",
              ].map((region) => {
                const currentRegions =
                  form.watch("region")?.split(", ").filter(Boolean) || [];
                const isChecked = currentRegions.includes(region);

                return (
                  <label
                    key={region}
                    className="flex items-center space-x-2 cursor-pointer"
                  >
                    <input
                      type="checkbox"
                      checked={isChecked}
                      disabled={isPending}
                      onChange={(e) => {
                        const current = currentRegions;
                        const newRegions = e.target.checked
                          ? [...current, region]
                          : current.filter((r) => r !== region);
                        form.setValue("region", newRegions.join(", "));
                      }}
                      className="rounded border-gray-300"
                    />
                    <span className="text-sm">{region}</span>
                  </label>
                );
              })}
            </div>
          </div>
        </div>
      </div>

      <hr className="my-6 border-border" />

      {/* --- Social Media --- */}
      <div>
        <h3 className="text-md font-semibold mb-2 text-ink">Social Media</h3>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <FormInput
            id="facebook_url"
            label="Facebook URL"
            register={form.register}
            error={form.formState.errors.facebook_url}
            disabled={isPending}
          />
          <FormInput
            id="instagram_url"
            label="Instagram URL"
            register={form.register}
            error={form.formState.errors.instagram_url}
            disabled={isPending}
          />
          <FormInput
            id="video_url"
            label="Video URL (YouTube/Vimeo)"
            register={form.register}
            error={form.formState.errors.video_url as any}
            disabled={isPending}
            helpText="Must start with https://youtu or https://vimeo"
          />
          <FormInput
            id="custom_link_url"
            label="Promo Video (YouTube/Vimeo URL)"
            register={form.register}
            error={form.formState.errors.custom_link_url as any}
            disabled={isPending}
            helpText="Suggested length under 3 minutes."
          />
        </div>
      </div>

      <hr className="my-6 border-border" />

      {/* --- Profile Content --- */}
      <div>
        <h3 className="text-md font-semibold mb-2 text-ink">Profile Content</h3>
        <div className="space-y-4">
          <FormTextarea
            id="what_you_offer"
            label="What You Offer (Short Bio)"
            register={form.register}
            disabled={isPending}
            rows={6}
          />
          <FormTextarea
            id="why_is_it_unique"
            label="What Makes This Unique"
            register={form.register}
            disabled={isPending}
            rows={4}
          />
          <FormTextarea
            id="extras_notes"
            label="Additional Notes"
            register={form.register}
            disabled={isPending}
            rows={2}
          />
          <p className="text-xs text-ink/80">
            Tip: You can paste basic HTML (p, strong, em, a, ul, li). It will be
            stored as text. We sanitize on render to prevent XSS.
          </p>
        </div>
      </div>

      <hr className="my-6 border-border" />

      {/* --- Platform Status --- */}
      <div>
        <h3 className="text-md font-semibold mb-2 text-paper">
          Platform Status
        </h3>
        <div className="grid grid-cols-2 md:grid-cols-3 gap-4">
          <FormCheckbox
            id="is_claimed"
            label="Listing is Claimed"
            register={form.register}
            disabled={isPending}
          />
          <FormCheckbox
            id="is_active"
            label="Listing is Active"
            register={form.register}
            disabled={isPending}
          />
          <FormCheckbox
            id="featured"
            label="Is Featured"
            register={form.register}
            disabled={isPending}
          />
          <FormCheckbox
            id="is_approved_101"
            label="101 Approved Badge"
            register={form.register}
            disabled={isPending}
          />
          <FormCheckbox
            id="ca_permit_required"
            label="CA Performer Permit Required"
            register={form.register}
            disabled={isPending}
          />
          <FormCheckbox
            id="is_bonded"
            label="Bonded for Advanced Fees"
            register={form.register}
            disabled={isPending}
          />
        </div>
        {/* Bond Number */}
        <div className="max-w-sm pt-2">
          <FormInput
            id="bond_number"
            label="Bond Number"
            register={form.register}
            disabled={isPending}
          />
        </div>
      </div>

      <div className="flex justify-between items-center pt-6 sticky bottom-0 bg-card py-4">
        {/* Left Side: Delete */}
        <Button
          type="button"
          variant="destructive"
          onClick={handleDelete}
          disabled={isPending}
          className="bg-red-600 hover:bg-red-700 text-white"
        >
          Delete Listing
        </Button>

        {/* Right Side: Cancel & Save */}
        <div className="flex gap-2">
          <Button
            type="button"
            variant="ghost"
            onClick={() => {
              if (onFinished) {
                onFinished({ status: "error", message: "Update cancelled." });
              } else {
                router.push("/dashboard/admin/listings");
              }
            }}
            disabled={isPending}
          >
            Cancel
          </Button>
          <Button
            type="submit"
            disabled={isPending || isImageUploading || isGalleryUploading}
            onClick={() => console.log("Save Changes button clicked!")}
          >
            {isPending || isImageUploading || isGalleryUploading
              ? "Uploading..."
              : "Save Changes"}
          </Button>
        </div>
      </div>
    </form>
  );
}
